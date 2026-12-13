# LineBeacon

LineBeacon connects a lecturer’s explanations to the lines, passages and slides students need to revisit. The native Node.js server serves the lecturer and student app, lesson cues, shared files, live presentation streams and Beacon’s guide API.

## Start locally

Use Node.js 24 or later.

    npm ci
    npm start

Open http://localhost:3000. The synthetic lesson is at http://localhost:3000/?view=student&room=coding-demo. It supports navigation, lesson search, note guides and read-aloud with an on-device voice. Whisper uses its existing optional loopback inference endpoint.

For a one-time Gemini setup, copy [.env.example](.env.example) to .env. In that private file, set BEACON_GEMINI_API_KEY, enable BEACON_AI_EXTERNAL_ALLOWED and list approved rooms in BEACON_AI_ALLOWED_ROOMS. Keep the loopback bind for local Gemini testing. Enable BEACON_AI_ALLOW_IMAGES only if the approval covers slide images. Subsequent npm start runs load .env automatically. Hosting environments use their secret store and service configuration.

Students use the existing text and voice controls. Beacon resolves local actions first, then sends relevant lesson evidence for an explanation if the classroom and user permit external processing. The student UI discloses when Google may receive their question or lesson material and labels AI interpretations. If Google is unavailable, students can continue using the lesson feed and navigation.

## Try the lecturer and student example on Windows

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

## Verify

    npm test
    npm run benchmark:ai

The benchmark simulates 100 students with a mocked provider. The optional live check requires a configured credential and permission to send one synthetic question to Google.

    npm run smoke:gemini -- --confirm

See the [AI implementation and pilot deployment guide](docs/ai-deployment.md) for the audit, models, policies and operational limits.

## Try the Supabase classroom locally

Apply the [classroom migration](supabase/migrations/20261211000000_create_classroom_demo.sql). In Supabase Auth, create a confirmed test user and add their user ID to room_members for coding-demo with the student role.

Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY in .env and change BEACON_ACCESS_MODE to supabase. Start with npm start and open http://127.0.0.1:3000/?view=student&room=coding-demo. Sign in with the test account to read the Supabase lesson notes. The pilot uses a browser session cookie for up to an hour. Sign in again when it expires.

To teach, create a separate confirmed Supabase user and assign their user ID to coding-demo in room_members with the lecturer role. Open the classroom with view=lecturer, choose a code line or table cell, write an explanation and select Publish note. Teachers can edit or delete published notes. Students see changes when the active lesson feed refreshes.

For hosted live slides, apply the [live classroom slides migration](supabase/migrations/20261212000000_live_classroom_slides.sql) in the same Supabase project. A lecturer can open a PDF, PowerPoint, or group of slide images in the teaching view, then select **Share slides live**. Signed-in members of the same classroom see the current slide and follow the lecturer’s Previous and Next buttons. Select **Stop sharing slides** to end the session.

The browser opens decks up to 40 MB. LineBeacon shares rendered slide images and available PDF text. The original deck stays in the lecturer’s browser. The student view checks for changes about every two seconds while the tab is visible.

For live microphone audio, apply the [live classroom audio migration](supabase/migrations/20261212000001_live_classroom_audio.sql). In the teaching view, click **Share microphone** and allow microphone access. Students click **Listen live** in the same room. Audio is buffered briefly in Supabase so students can listen while following slides or notes. **Stop microphone** ends the stream.

To record a cue in the hosted classroom, select a point on a slide, a code line, or a table cell, then click **Start cue**. **Stop cue** runs English Whisper transcription in the browser and posts the transcript to the classroom notes. The cue stays attached to its original selection, and the cue recording stays in the lecturer’s browser. A cue can contain up to 90 seconds of audio. The first cue can take longer while the browser downloads Whisper. When running the Supabase classroom locally, run `npm run build` first to fetch and prepare the public model assets.

## Publish the classroom preview to Vercel

Vercel builds static classroom and slide-rendering assets with npm run build and runs the classroom's Node.js endpoints in api/. For a project already connected to GitHub, set these in the Vercel project's Environment Variables. Select Production when main is the production branch. Select Preview as well if you want to test branch deployments.

| Setting | Value |
| --- | --- |
| BEACON_ACCESS_MODE | supabase |
| SUPABASE_URL | The Supabase project URL |
| SUPABASE_PUBLISHABLE_KEY | The Supabase publishable key |

A GitHub-connected project deploys from its configured branch. For a CLI-only preview, use npx.cmd vercel link and npx.cmd vercel deploy. Open the Vercel HTTPS URL and sign in as your test student. The local .env is excluded from the upload by .vercelignore. The hosted classroom keeps Gemini off until you [enable it for approved rooms and members](docs/ai-deployment.md#enable-gemini-on-vercel-with-supabase).
