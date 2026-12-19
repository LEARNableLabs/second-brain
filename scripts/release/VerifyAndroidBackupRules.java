import com.android.aapt.ConfigurationOuterClass.Configuration;
import com.android.aapt.Resources.FileReference;
import com.android.aapt.Resources.ResourceTable;
import com.android.aapt.Resources.XmlElement;
import com.android.aapt.Resources.XmlNode;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.zip.ZipFile;

class VerifyAndroidBackupRules {
    private static final Set<String> DOMAINS = Set.of(
        "root", "file", "database", "sharedpref", "external",
        "device_root", "device_file", "device_database", "device_sharedpref"
    );

    public static void main(String[] arguments) throws IOException {
        try (ZipFile bundle = new ZipFile(arguments[0])) {
            verify(bundle);
        } catch (IllegalArgumentException error) {
            System.err.println("The Android App Bundle has incomplete backup exclusions: " + error.getMessage());
            System.exit(1);
        }
    }

    private static InputStream open(ZipFile bundle, String path) throws IOException {
        var entry = bundle.getEntry(path);
        if (entry == null) throw new IllegalArgumentException("missing " + path);
        return bundle.getInputStream(entry);
    }

    private static void verify(ZipFile bundle) throws IOException {
        ResourceTable table;
        try (InputStream data = open(bundle, "base/resources.pb")) {
            table = ResourceTable.parseFrom(data);
        }
        var entries = table.getPackageList().stream()
            .filter(pkg -> pkg.getPackageName().equals("org.learnablelabs.secondbrain"))
            .flatMap(pkg -> pkg.getTypeList().stream())
            .filter(type -> type.getName().equals("xml"))
            .flatMap(type -> type.getEntryList().stream())
            .filter(entry -> entry.getName().equals("local_data_rules"))
            .flatMap(entry -> entry.getConfigValueList().stream())
            .toList();
        if (entries.stream().noneMatch(entry -> entry.getConfig().equals(Configuration.getDefaultInstance()))) {
            throw new IllegalArgumentException("missing default local_data_rules resource");
        }

        for (var entry : entries) {
            var file = entry.getValue().getItem().getFile();
            if (file.getType() != FileReference.Type.PROTO_XML || !file.getPath().startsWith("res/")) {
                throw new IllegalArgumentException("local_data_rules must be an XML file in the base module");
            }
            try (InputStream data = open(bundle, "base/" + file.getPath())) {
                verifyRules(XmlNode.parseFrom(data).getElement());
            }
        }
    }

    private static void verifyRules(XmlElement root) {
        if (!root.getName().equals("data-extraction-rules") || !root.getNamespaceUri().isEmpty()) {
            throw new IllegalArgumentException("expected <data-extraction-rules>");
        }
        List<String> sections = root.getChildList().stream().map(node -> node.getElement().getName()).toList();
        if (sections.size() != 2 || !sections.containsAll(List.of("cloud-backup", "device-transfer"))) {
            throw new IllegalArgumentException("expected cloud backup and device transfer sections");
        }
        for (XmlNode section : root.getChildList()) {
            var domains = new HashSet<String>();
            XmlElement container = section.getElement();
            if (!container.getNamespaceUri().isEmpty()) throw new IllegalArgumentException("unexpected backup section namespace");
            for (XmlNode child : container.getChildList()) {
                XmlElement rule = child.getElement();
                Map<String, String> attributes = rule.getAttributeList().stream()
                    .filter(attribute -> attribute.getNamespaceUri().isEmpty() && !attribute.hasCompiledItem())
                    .collect(Collectors.toMap(attribute -> attribute.getName(), attribute -> attribute.getValue(),
                                              (first, second) -> ""));
                String domain = attributes.get("domain");
                if (!rule.getName().equals("exclude") || rule.getChildCount() != 0 || rule.getAttributeCount() != 2
                    || !rule.getNamespaceUri().isEmpty() || !".".equals(attributes.get("path")) || domain == null
                    || !domains.add(domain)) {
                    throw new IllegalArgumentException("expected one whole-domain exclusion per rule");
                }
            }
            if (!domains.equals(DOMAINS)) {
                throw new IllegalArgumentException("expected every storage domain in " + section.getElement().getName());
            }
        }
    }
}
