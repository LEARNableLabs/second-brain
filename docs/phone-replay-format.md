# Phone replay MP4 format

`second-brain recap --mp4` writes a standard MP4 with H.264 video, AAC narration, and captions drawn into the frame. The phone replay stores the existing version 1 replay JSON in a final MP4 `uuid` user extension box. Ordinary players can use the video tracks. [MP4 box registry](https://mp4ra.org/registered-types/boxes)

Integers are unsigned big-endian. The final box is laid out as follows.

| Field | Bytes | Value |
| --- | ---: | --- |
| Box length | 4 | JSON byte length plus 36 |
| Box type | 4 | `uuid` |
| User type | 16 | `8d6ee87d-d436-45b1-aca8-138a04e6992d` as bytes |
| Replay | Variable | UTF-8 JSON, at most 2 MiB |
| Replay length | 4 | JSON byte length |
| Footer marker | 8 | ASCII `SBMP4V01` |

New exports can carry a **transcript box** immediately before the replay box. It uses the same layout with user type `c6a205a9-b63e-4aac-beda-b68d08b4acbb` and footer marker `SBTXTV01`. Its UTF-8 JSON is an array of up to 32 scenes, each with a `title` and a nonempty `speech` array of narration paragraphs. The transcript can use up to 128 KiB. The renderer leaves out the box if it exceeds that limit or would push the transfer over 64 MiB.

Phone import verifies and removes the final replay box from a staged copy before validating the video tracks. The optional transcript stays in the movie and travels with video exports. The library keeps source records and the lesson in its separate replay record. The whole transfer file must fit the 64 MiB import limit. Earlier replay files open with their original captions and lesson.
