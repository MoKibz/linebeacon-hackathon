# LineBeacon

LineBeacon is a local teaching web app. A lecturer shares slides or a document, selects a passage with the cursor, and starts a cue. Students see the shared page and lesson notes as Beacon transcribes the explanation.

## Run locally on Windows

Install Node.js 24, then run these commands in PowerShell from the repository folder.

~~~powershell
npm.cmd ci
$env:BEACON_HOST = '127.0.0.1'
$env:PORT = '38464'
npm.cmd start
~~~

- Open [Teacher](http://127.0.0.1:38464/?view=lecturer&room=java-demo). Upload the [Java example](examples/java-coding-example.pdf), then choose **Open screen-share view**.
- Open [Student](http://127.0.0.1:38464/?view=student&room=java-demo) to follow the live page and notes in the same room.
- On the teacher’s screen share, select text and right-click to start a cue. Use **Stop cue** when the explanation ends. Teacher edits update the student note.
- The [castle courtyard sample](examples/castle-courtyard.pdf) gives you a diagram and selectable text to try.

## Local microphone transcription

Download a [whisper.cpp Windows release](https://github.com/ggml-org/whisper.cpp/releases) that includes **whisper-server.exe** and the [Whisper Small model](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-small.bin). Start Whisper in a separate PowerShell window, adjusting the model path to match your download.

~~~powershell
.\whisper-server.exe -m .\ggml-small.bin --host 127.0.0.1 --port 8178
~~~

Allow microphone access when prompted. Beacon sends microphone audio to the local Whisper server. Notes and uploads are held in memory for the running Beacon session.

## Optional Gemini guide

Gemini is off by default. Set **BEACON_GEMINI_API_KEY** privately in the server’s environment before starting Beacon to enable the student guide. When a student selects **Use Gemini**, Beacon sends the question and relevant shared material to Google. The guide can point at a PDF line, a slide region, or a document passage.

## Tests

~~~powershell
npm.cmd test
~~~
