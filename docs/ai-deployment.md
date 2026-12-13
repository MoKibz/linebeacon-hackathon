# LineBeacon V2 AI operations

## Audit and request flow

The original workspace passed 22 tests. The student Gemini checkbox controlled activation, and Ask could send a navigation or read-aloud command to Gemini before trying local actions. The API accepted a room name without checking membership. It assembled broad context, used a 2,400-token output ceiling, included a slide unless an exact numbered line matched, and immediately tried a hardcoded fallback for several failure types. Requests had no shared work, provider budget or combined deadline. A guide could also move focus when reopening a source.

The student UI sends one JSON request per submitted question. The server checks access, then routes navigation, reading, search and lecturer note tours locally. Search shows choices for close matches. Beacon uses Gemini for explanations with relevant teaching evidence and for visual requests when room policy permits images and text is insufficient. A visual location with a known authorised anchor can open directly. The guide builds evidence from an active broadcast or published notes, including their reference IDs. A file open in the student’s viewer needs an active broadcast for that page or a published cue on it to supply AI evidence. Full files are never sent.

The guide shortlists cues, document blocks or nearby numbered lines and removes duplicate text. It estimates input from UTF-8 size with template and schema overhead, adding 1,120 estimated tokens for an image. The default output ceiling is 600 tokens. Exact-line explanations can use up to 240, and general text explanations can use up to 420. Visual and multi-step ceilings can increase within the configured 1,000-token maximum. The validator checks exact IDs and coordinates selected by the server, rejects invalid guides and renders explanations as text. An empty guide indicates insufficient evidence.

## Models and cost

Standard API prices and model status checked on 11 December 2026. Prices are USD per million tokens. All three models support structured JSON and image input. Google publishes model positioning and project-tier rate limits. The mock benchmark measures local performance with a fixed provider delay. Live latency and thinking usage depend on the project and workload.

| Model | Text or image input | Output incl. thinking | Behaviour and lifecycle |
| --- | ---: | ---: | --- |
| Gemini 3.5 Flash-Lite | $0.30 | $2.50 | Default stable Flash-Lite, designed for high throughput. Uses minimal thinking. No shutdown date announced. |
| Gemini 3.1 Flash-Lite | $0.25 | $1.50 | Lower unit cost, designed for low latency. Uses minimal thinking. Earliest shutdown date 7 May 2027. |
| Gemini 3.6 Flash | $0.75 through December, then $1.50 | $3.75 through December, then $7.50 | General Flash option with low thinking in Beacon. App estimates use the published January 2027 rates. |

[Model catalogue](https://aistudio.google.com/docs/models) · [Model positioning](https://aistudio.google.com/docs/choosing-a-model) · [Prices](https://aistudio.google.com/docs/pricing) · [Lifecycle](https://aistudio.google.com/docs/deprecations) · [Thinking](https://aistudio.google.com/docs/thinking) · [Image tokens](https://aistudio.google.com/docs/media-resolution) · [Project rate limits](https://aistudio.google.com/docs/rate-limits)

Confirm the billing project’s model availability and limits in AI Studio. BEACON_GEMINI_MODEL selects the primary. BEACON_GEMINI_FALLBACK_MODEL starts blank and is used only for an unavailable model, within the same policy and spending limits. BEACON_GEMINI_PRICING_JSON accepts a JSON mapping from model IDs to two positive numbers, the reviewed input and output rates. Set BEACON_GEMINI_PRICING_DATE to their verification date in YYYY-MM-DD format.

## Access and university policy

The Vercel deployment uses Supabase Auth and room membership. On a self-hosted installation with enterprise identity, use an authenticated classroom gateway on the same public origin as the app. The gateway authenticates university users, verifies membership and lecturer roles against institutional records, removes inbound X-Beacon headers and adds the trusted headers below. Restrict the private upstream to the gateway and authorised operators. Use HTTPS and store the randomly generated shared secret in both services’ secret stores. Exclude authorisation headers, raw request bodies and query strings with student data from proxy logs.

| Gateway header | Verified value |
| --- | --- |
| X-Beacon-Gateway-Token | Shared random secret matching BEACON_GATEWAY_TOKEN. |
| X-Beacon-User | Stable pseudonymous user ID from the institutional identity system. |
| X-Beacon-Rooms | Comma-separated ASCII room and role pairs, for example course-1:lecturer,course-2:student. |
| X-Beacon-External-AI | true only when that user is allowed external processing under the applicable policy. |
| X-Beacon-Admin | true only for staff allowed to read aggregate usage. |
| X-Forwarded-Host | Original public hostname if the proxy changes the upstream Host. The gateway sets it from its known origin. |

Set BEACON_ACCESS_MODE to gateway and use a unique BEACON_TENANT_ID per university deployment. Room checks apply to cues, files, live presentations and guides. Publishing requires lecturer membership. Operators can disable external processing globally, by room or for an individual user through the gateway. The gateway is an integration dependency. Hosting platform authentication alone does not supply room membership or these headers. The open demo mode is for synthetic data and can call Gemini only from a directly loopback-bound development server with external processing approved.

Google’s Gemini API terms require paid services when making an API client available to users in the UK, EEA or Switzerland and restrict clients directed at or likely to be accessed by under-18s. The terms describe product improvement and possible review under unpaid services, regional exceptions, and limited prompt and response logging for paid-service abuse prevention and legal obligations. Confirm the applicable terms, processor safeguards and retention before use with university data. [Gemini API terms](https://aistudio.google.com/docs/terms)

Ask the institution’s data protection team to assess controller and processor roles, lawful basis, data flows, international transfers and whether a DPIA is required. Agree processor terms, retention, data rights, approved audiences and a response plan for data incidents. [ICO AI governance and DPIAs](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/artificial-intelligence/guidance-on-ai-and-data-protection/what-are-the-accountability-and-governance-implications-of-ai)

## Enable Gemini on Vercel with Supabase

1. In your Supabase project’s SQL Editor, run the [hosted Gemini migration](../supabase/migrations/20261213000000_hosted_gemini.sql), the [quota hardening migration](../supabase/migrations/20261213000001_harden_hosted_gemini.sql), then the [signed reservations migration](../supabase/migrations/20261213000002_signed_gemini_reservations.sql). Apply each migration once. The third migration works with your existing fingerprint and Vercel reservation secret.
2. Generate a new reservation secret in your own PowerShell window. This is separate from your Google key. Keep the output private.

   ```powershell
   $quotaBytes = New-Object byte[] 32
   $quotaRandom = [Security.Cryptography.RandomNumberGenerator]::Create()
   $quotaRandom.GetBytes($quotaBytes)
   $quotaRandom.Dispose()
   $quotaSecret = [BitConverter]::ToString($quotaBytes).Replace('-', '').ToLowerInvariant()
   $quotaHasher = [Security.Cryptography.SHA256]::Create()
   $quotaHash = [BitConverter]::ToString($quotaHasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($quotaSecret))).Replace('-', '').ToLowerInvariant()
   $quotaHasher.Dispose()
   Write-Output "Vercel reservation secret: $quotaSecret"
   Write-Output "Supabase SHA-256 fingerprint: $quotaHash"
   ```

   In Supabase SQL Editor, store only the SHA-256 fingerprint printed by the script.

   ```sql
   insert into linebeacon_private.gemini_billing_config (reservation_secret_sha256)
   values ('replace-with-the-sha-256-fingerprint')
   on conflict (singleton) do update
   set reservation_secret_sha256 = excluded.reservation_secret_sha256;
   ```

3. Set `external_ai_allowed` to `true` in `rooms` for the approved room and in `room_members` for each approved account in that room. In Vercel **Settings → Environment Variables**, add these **Production** values. Use a separate Google project and a key restricted to the Gemini API. For users in the UK, EEA, or Switzerland, Google’s terms require a billing-enabled project. [Restrict a Gemini API key](https://aistudio.google.com/docs/api-key#method-a-restrict-the-key-to-the-gemini-api-only-ai-studio) · [Google’s terms](https://aistudio.google.com/docs/terms)

   | Variable | Value |
   | --- | --- |
   | `BEACON_GEMINI_API_KEY` | The key from Google AI Studio, saved as a Secret |
   | `BEACON_GEMINI_QUOTA_SECRET` | The reservation secret from PowerShell, saved as a Secret |
   | `BEACON_AI_ENABLED` | `true` |
   | `BEACON_AI_EXTERNAL_ALLOWED` | `true` |
   | `BEACON_AI_ALLOWED_ROOMS` | Approved room IDs separated by commas, for example `coding-demo` |

4. Redeploy on Vercel. Sign in with an approved student account and select **Use Gemini for explanations** in **Ask Beacon**. Ask about a published cue or a live slide with text. Search, navigation, and read-aloud still use the classroom’s local tools. [Vercel environment variables](https://vercel.com/docs/environment-variables/managing-environment-variables)

Hosted Gemini receives the question and bounded text excerpts from notes or the current slide. Before each call or retry, Supabase verifies the server reservation secret and the user’s membership, then reserves the estimated cost with a minimum of $0.005 per attempt. The shared ledger blocks new reservations above $1 per rolling 24 hours or $5 per UTC calendar month. Each approved account can reserve up to 30 attempts per rolling 24 hours. The existing per-minute limits also apply across Vercel instances. Reservations stay charged to the app’s ledger when a request times out or fails. The ledger covers LineBeacon requests and uses estimates. For control over charges made directly with the Google key, set a project spend cap in Google AI Studio and leave prepaid auto-reload off if you want to control top-ups manually. Google’s billing cutoffs can be delayed. [Gemini API billing controls](https://aistudio.google.com/docs/billing#spend-caps)

Gemini stays off when its enable flag or reservation secret is missing. To pause it immediately while a deployment is still live, remove the reservation fingerprint from `linebeacon_private.gemini_billing_config` or set the room’s `external_ai_allowed` flag to `false`. If the Google key is exposed, revoke it in Google AI Studio.

## Runtime controls and monitoring

[.env.example](../.env.example) lists supported settings and initial limits. Those cover question length, context, screenshots, deadlines, retries, queue and concurrency, per-user, per-room and global rates, and daily and monthly spending estimates. Store BEACON_GEMINI_API_KEY and BEACON_GATEWAY_TOKEN as secrets. The API keeps configured secrets and provider errors out of student responses.

Identical narrowly templated numbered-line questions share work across users with the same authorised room role. Other questions use per-user cache entries. Cache keys bind answers to the tenant, room, cue and scene revisions, page, model, prompt, permissions and evidence. Cache entries expire after 30 minutes by default. Provider errors and invalid responses are excluded. Leaving a guide cancels that user’s wait. The provider fetch is aborted where possible when the last waiting user leaves.

Each attempt is rate-limited and makes a cost reservation before dispatch. The estimate includes a thinking allowance and is reconciled from usageMetadata. Transient errors back off with jitter within the total deadline, including provider retry hints. A circuit breaker pauses after repeated failures, credential or permission errors, and exhausted quota. Valid authorised cache entries remain usable during a provider outage. UTC daily and monthly estimates reset on process restart. Estimates may differ from bills, and provider usage can exceed a reservation. Configure provider-side project quotas and spending controls for a pilot.

GET /api/ai/usage is available to gateway administrators and direct loopback development users. It summarizes routing, cache, latency, tokens, retries, request outcomes and estimated cost. It excludes lesson content, questions, screenshots, credentials and user identities.

GET /healthz and GET /readyz report application serving health. GET /api/guide?room=coding-demo reports AI readiness and processing policy to a permitted user. The readiness check uses local state, so the first real request verifies credential and model validity. SIGTERM and SIGINT cancel AI work, close the live streams and allow connections a short drain.

## Scalability check

Run npm run benchmark:ai to repeat the synthetic workload with 100 distinct authorised users in one room. Local navigation made zero provider requests. A simultaneous burst of the same numbered-line question made one mocked provider request. Repeating it with a warm cache made zero additional provider requests. The mock reported 600 input, 45 output and 10 thinking tokens, an estimated $0.0003175 at the configured rates. This exercises process-level request coalescing and caching. Model latency, real quotas and HTTP throughput with active classes need separate pilot measurements.

## Single-instance container pilot

    docker build -t linebeacon:pilot .
    docker run --rm -p 8080:8080 linebeacon:pilot

This starts the synthetic demo. Node serves the platform PORT. The production command is node server.js, also exposed through npm run start:production.

For Cloud Run, put the image in an approved registry. Deploy with the gateway service identity as the permitted invoker, a compatible private ingress path, one service instance, one traffic-serving revision and /healthz as the startup probe. Route all browser traffic through the gateway, including the SSE presentation stream. Set the approved room list and mount both secrets from Secret Manager. Allow the gateway and Cloud Run to accept long-lived streams and account for reconnects. Size concurrency for streams plus ordinary HTTP requests. Cloud Run’s HTTP/1 request limit is 32 MiB including upload framing. Whisper voice transcription needs the existing inference service on loopback if required in a hosted pilot. [Runtime](https://docs.cloud.google.com/run/docs/container-contract) · [Streaming](https://docs.cloud.google.com/run/docs/triggering/websockets) · [Secrets](https://docs.cloud.google.com/run/docs/configuring/services/secrets) · [Quotas](https://docs.cloud.google.com/run/quotas)

| Host | Pilot fit and cost |
| --- | --- |
| Cloud Run | Private authenticated upstream and Secret Manager. Usage-based compute, requests and egress. Scale-to-zero introduces cold starts and can drop lesson state. A minimum instance can improve warm availability at additional cost. Long-lived streams occupy concurrency and can incur charges. |
| Railway | A single long-running service is possible. Hobby starts at $5 per month with usage credit and charges above it, and Pro starts at $20. Verify the private gateway path for the chosen plan. |
| Render | A paid single web service can support a pilot. The free plan idles after 15 minutes without inbound traffic and takes about a minute to wake, which can disrupt an in-memory class. |

[Cloud Run pricing](https://cloud.google.com/run/pricing) · [Railway plans](https://docs.railway.com/pricing/plans) · [Render pricing](https://render.com/pricing) · [Render free-tier behaviour](https://render.com/docs/free)

Room history, uploaded files, live states, caches and budgets currently live in one process. After a restart, lecturers reconnect and republish from their source materials. Keep pilots on one instance and revision, and schedule rollouts outside teaching. Before scaling, use private object storage, durable room and cue records, shared live fan-out, a distributed cache and rate limiter, and a transactional spending ledger. Keep tenant and room access bound to every storage key. Session affinity alone cannot coordinate instances or recover state after a restart. [Cloud Run session affinity](https://docs.cloud.google.com/run/docs/configuring/session-affinity)
