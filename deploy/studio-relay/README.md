# Studio Relay in DEV

The sample ingress uses the `agentkit-dev` namespace. Replace `studio-relay-dev.example.com` in the manifest and commands with your DNS name. Supply a matching TLS Secret, an image registry and the credentials for that registry. `/_studio-relay` reaches authenticated relay control on 8787. The other routes reach the local Studio web server through 8788. The public ingress terminates TLS and preserves the request host. Studio still authenticates its browser sessions.

## Deploy an image

Build from the Studio repository root and publish a DEV tag for Linux amd64.

```sh
docker buildx build --platform linux/amd64 --push \
  -f deploy/studio-relay/Dockerfile \
  -t 'registry.example.com/team/agentkit-studio-relay:<dev-tag>' .
```

Select the DEV management kubeconfig. On the first deployment, generate a relay credential in a local private file. The connector reads this same file. Keep it outside release artifacts and out of command arguments.

```sh
umask 077
mkdir -p .scratch/studio-relay-dev
RELAY_TOKEN_FILE=.scratch/studio-relay-dev/token
if [ ! -e "$RELAY_TOKEN_FILE" ]; then
  node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))' > "$RELAY_TOKEN_FILE"
fi
kubectl -n agentkit-dev create secret generic agentkit-studio-relay-dev-token \
  --from-file="token=$RELAY_TOKEN_FILE"
```

Render `dev.yaml` with the published digest before applying. Repeat deployments reuse the existing secret. The single replica is required because the active connector and tickets are held in memory.

```sh
RELAY_IMAGE='registry.example.com/team/agentkit-studio-relay@sha256:<digest>'
sed "s|image: studio-relay-dev-image|image: $RELAY_IMAGE|" deploy/studio-relay/dev.yaml \
  | kubectl -n agentkit-dev apply --server-side --field-manager=studio-relay-dev -f -
kubectl -n agentkit-dev rollout status deployment/agentkit-studio-relay-dev
curl --fail --silent --show-error https://studio-relay-dev.example.com/_studio-relay/healthz
```

The health response reports connector presence. Until Studio connects, the application endpoint returns HTTP 503. The control WebSocket requires the relay credential on every upgrade.

## Route named Hosts from a private gateway

Set `STUDIO_RELAY_ROUTING_FILE` on the Relay to a mounted private JSON file with two fields. `hosts` maps Host IDs to connector credentials. `gatewayToken` authenticates the gateway to the private edge listener. Generate a distinct credential for each entry and the gateway using the command above. The scoped service uses the routing file in place of `STUDIO_RELAY_TOKEN_FILE`.

Start each connector with its own `STUDIO_RELAY_TOKEN_FILE` and `connect --url https://<relay-control-origin>/ --host-id <host-id> --port <local-studio-port>`. The public ingress exposes the control WebSocket. The gateway keeps port 8788 private, authorizes a user's access to the paired Host, and opens a stream with HTTP `CONNECT <host-id>:443` and its gateway credential. The authority names a configured Host. After the Relay returns 200, the gateway sends the original Studio HTTP request or WebSocket upgrade over the stream. Each Host has an independent connector and the Relay accepts its stream tickets only once.

## Verify the DEV route

Use a client that trusts the ingress certificate issuer. To test a specific load balancer, resolve the DNS name to the ingress address while preserving the TLS hostname.

```sh
kubectl -n agentkit-dev get ingress agentkit-studio-relay-dev
curl --resolve 'studio-relay-dev.example.com:443:<dev-ingress-ip>' \
  --fail --silent --show-error https://studio-relay-dev.example.com/_studio-relay/healthz
```

## Deploy the public DEV endpoint for a phone test

Select the DEV management kubeconfig before applying the dedicated KCE LoadBalancer Service in `agentkit-dev`. It uses a public EIP billed by traffic. The Service exposes only TCP 80 and 443 to the TLS proxy.

```sh
kubectl apply --server-side --field-manager=studio-relay-dev-public -f deploy/studio-relay/dev-public-service.yaml
kubectl -n agentkit-dev get svc agentkit-studio-relay-dev-public -w
```

Once KCE assigns the public IPv4 address, set `PUBLIC_IP` to that address. Use a registry mirror of the official Caddy image pinned by digest and a DEV storage class that can supply a 20Gi ReadWriteOnce volume. The volume stores the active certificate and key across pod restarts.

```sh
PUBLIC_IP=$(kubectl -n agentkit-dev get svc agentkit-studio-relay-dev-public -o jsonpath='{.status.loadBalancer.ingress[0].ip}')
test -n "$PUBLIC_IP"
EDGE_IMAGE='caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0'
STORAGE_CLASS='<storage-class>'
sed -e "s|STUDIO_RELAY_EDGE_IMAGE|$EDGE_IMAGE|" \
    -e "s|STUDIO_RELAY_EDGE_IP|$PUBLIC_IP|" \
    -e "s|STUDIO_RELAY_STORAGE_CLASS|$STORAGE_CLASS|" deploy/studio-relay/dev-public-edge.yaml \
  | kubectl apply --server-side --field-manager=studio-relay-dev-public -f -
kubectl -n agentkit-dev rollout status deployment/agentkit-studio-relay-dev-public
bash scripts/studio-relay/certify-dev-public.sh
curl --fail --silent --show-error "https://$PUBLIC_IP/_studio-relay/healthz"
```

Run the certificate command on an operator machine with `uvx`, OpenSSL, access to the DEV Kubernetes API, and outbound access to Let's Encrypt. The pod does not need public egress to run this command. Certbot uses the `shortlived` profile and publishes only the HTTP-01 challenge to the DEV proxy. It stores the ACME account in the private local state directory and installs the certificate over the Kubernetes API. Run the same command before expiry to renew the certificate. The public IP certificate lasts 160 hours.

Verify the HTTPS health endpoint with normal certificate validation before pairing. The proxy preserves the public Host and routes WebSocket upgrades through the same origin.

Launch the isolated Studio host with `--url "https://$PUBLIC_IP/"` and point its connector at that same address. Stop any previous test connector for this Relay before switching. Once health reports `connected: true`, generate a QR code from the local owner session under **设置 → 远程连接**. Scan it on the phone and enter the six-digit confirmation code displayed beside it. The invitation expires after two minutes or five incorrect confirmation attempts.

To retire this endpoint, delete the dedicated public Service and Deployment. Check the PVC and its retained volume before releasing the disk that holds the certificate.

## Open a scoped DEV native DSH session

Launch the isolated Studio profile with `scripts/studio-relay/launch-dev.mjs --native-dsh-config` and the path to a JSON file owned by the current user with mode `0600`. The file must define `origin`, `token`, `agentId`, `agentName`, `sessionId`, `versionId`, `manifestSha256` and a `principal` containing `identityNamespace`, `businessTenantId`, `subjectType` and `subjectId`. Use an HTTPS Runtime origin or a loopback port forward and identify one session already owned by that principal.

Enable `AGENTKIT_MANAGED_DSH_REMOTE=1` on the isolated Runtime. After the Studio Host validates the deployment and session owner, **打开 DEV 原生 DSH 会话** appears under **智能体 → 云端**. Its native Mux observation triggers refreshes of the authoritative Runtime history. Session writes use the same private Runtime and the existing managed RunAgent contract. The browser receives the session reference and observation state.

## Deploy the browser entry for managed DSH

Build the mobile app with `pnpm build:mobile-remote`. Package `dist/mobile-remote` with `deploy/studio-relay/mobile.Dockerfile`, passing the pinned Caddy image as `MOBILE_EDGE_IMAGE`. Set `AGENTKIT_MOBILE_GATEWAY` to the internal Gateway Router address. The mobile site serves the app at `/` and sends `/agentengine/mobile/v1/` HTTP and WebSocket requests to that Router.

Terminate HTTPS at the public ingress and preserve the public Host. Set the Gateway chart's `router.mobileRemoteOrigin` to the same origin. Create a private Dashboard link for the DSH Agent with `Path=/agentengine/native-dsh/v1/PairMobile`. Opening that link on the computer sets the private Hosted UI session and opens the pairing page on the Agent origin. The owner can generate the two-minute QR, show the separate six-digit confirmation, view devices, cancel an unclaimed QR, and revoke this Agent's grant for a device. The phone submits the QR fragment and confirmation to `POST /agentengine/mobile/v1/pair`. The device credential can restore the selected cloud session on the next launch.

## Deploy the dedicated mobile entry

Install `deploy/studio-relay/helm` next to the data plane Gateway. Supply immutable site and Relay image digests, the registered Studio hostnames, a TLS Secret covering those hostnames and the portal, and the Relay routing Secret with its `routing.json` key. The chart runs one Relay with the mobile site and exposes its Gateway-only listener through a ClusterIP Service on port 8788.

Set the Gateway's `router.mobileRemoteOrigin` to `https://agentkit-remote.agent.kspmas.ksyun.com` and `router.studioRelaySecretName` to the separate Secret containing its `registry.json`. Set the registry's `edge` field to `http://<release-name>.<namespace>.svc.cluster.local:8788`. The Gateway registry and Relay routing Secret use the same Gateway credential. Use the exact Studio origins in both the Gateway registry and the chart's `studioHosts`.

Install first with `ingress.enabled=false` to verify the Gateway and Relay through their internal Services. Enable the ingress once those Services are ready.

When the mobile Router runs as a dedicated instance, set `gateway.cloudPairing=true` for the owner page assets and pairing actions on managed Agent origins. The ingress routes exact paths and uses the existing wildcard certificate for the Agent domain. Deploy the Router and mobile site together. After a Gateway rollout with device management, run `python -c 'import asyncio; from app.session.mobile_device import backfill_paired_device_indexes; print(asyncio.run(backfill_paired_device_indexes()))'` inside that Gateway once, then check device management through the owner UI. The command preserves issued device cookies and their original expiry.

The production mobile site can issue a dedicated certificate for the portal and registered Studio hostnames via the ACME HTTP-01 challenge. Run `bash scripts/studio-relay/certify-public-mobile.sh dry-run` with `AGENTKIT_MOBILE_CERT_KUBECONFIG` set to the production kubeconfig to verify the public challenge. Then run `issue` and set `ingress.tlsSecret=agentkit-mobile-remote-tls` on the release. The cloud pairing route uses its own `gateway.cloudTlsSecret`.

Run `issue` again near expiry. Run `renew-now` to test rotation explicitly, and `verify` to check the live certificate against the dedicated Secret. When `issue` reuses the active leaf, the script verifies the public endpoints with the existing Secret. It rejects older certificates and validates the Secret's Kubernetes resource version before publication. If ingress activation fails, the script restores the previous TLS data only while the Secret is still at the version written by that operation.

Record the certificate fingerprint served for each public origin before and after a certificate renewal. Check hostname, trust chain, expiry, and the changed leaf fingerprint with the live ingress address. Then fetch the mobile manifest and reconnect a paired device over WSS to verify the renewed entry.

```sh
host=agentkit-remote.agent.kspmas.ksyun.com
openssl s_client -connect "$host:443" -servername "$host" \
  -verify_hostname "$host" -verify_return_error </dev/null
openssl s_client -connect "$host:443" -servername "$host" </dev/null 2>/dev/null \
  | openssl x509 -noout -dates -fingerprint -sha256
curl --fail --silent --show-error "https://$host/manifest.webmanifest"
```

## Pair a desktop over the Internet

Desktop owners can use **设置 → 远程连接 → 开启手机远控** without requesting a hostname or installing a registration file. Once connected, choose **生成手机配对二维码**. Scan it in the phone browser, enter the six digits shown on the computer, then select the paired Studio. The phone can use mobile data. The computer needs an Internet connection and Studio must stay open. Turning the switch off disconnects the tunnel. Use **查看配对记录 → 撤销设备授权** to remove a phone permanently.

This requires coordinated support in the desktop, mobile site, Relay and Gateway. Self-service pairing is off by default. To prepare an environment with the feature enabled, use the following settings.

1. Use a portal directly under the configured domain, for example `phone.example.com`. Route `*.studio.example.com` to the same ingress with a dedicated wildcard TLS certificate. Set `desktopPairing.enabled=true` and `desktopPairing.tlsSecret` on the mobile chart. The portal still needs its own certificate. Keep the private CONNECT listener off the public ingress.
2. Set `allowDesktopPairing` to the boolean `true` in both the scoped Relay routing JSON and Gateway registry JSON. Retain the existing gateway bearer, private edge and cookie key. Both files require a `hosts` object, which may be empty in this mode. The chart's `studioHosts` list may also be empty. Reserve IDs matching `pc-[a-f0-9]{48}` for these desktops. Rate-limit new control connections and pairing requests at the Internet edge. The Relay keeps at most 128 dynamic routes by default.
3. The default desktop portal is `https://agentkit-remote.agent.kspmas.ksyun.com`. For a separate test environment, set `AGENTKIT_STUDIO_MOBILE_ORIGIN` to its HTTPS portal origin before starting the test desktop. Pairings are specific to that portal and profile. The desktop initiates the outbound connection. No inbound port or local network discovery is needed.

At first opt-in, Studio saves a random connector secret and private TLS key in the Host credential store. The public ID comes from the secret digest. Gateway verifies that binding and pins the desktop's self-signed certificate for the native login and later requests. The QR contains a single-use invitation. It omits the confirmation code, connector secret and private key. Changing the certificate invalidates the old pin and the phone needs to pair again.

To roll back, turn off self-service in both services and remove the wildcard route and frame origin. If there are no static Hosts, disable the mobile entry as well. Existing installations with explicit Host registration continue using the configuration below.

## Pair a preconfigured Studio with the mobile entry

Route each registered Studio hostname and the mobile entry to the same ingress with trusted HTTPS. Use sibling hostnames under the same DNS suffix. Set `AGENTKIT_STUDIO_REMOTE_HOSTS` to the space-separated Studio hostnames and `AGENTKIT_STUDIO_REMOTE_FRAME_ORIGINS` to their HTTPS origins. Set `AGENTKIT_STUDIO_RELAY_CONTROL` to the scoped Relay control Service address. The Relay edge port stays private and Gateway uses it to select a registered Host.

Set the Gateway chart's `router.studioRelaySecretName` to an existing Secret with a `registry.json` key. The registry contains `edge` with the private HTTP Relay edge address, `gatewayToken` with its gateway bearer, `cookieKey` with 32 random bytes encoded as unpadded base64url, and `hosts` keyed by registered Host ID. Each Host entry contains `origin`, `name`, `pairingKeySha256` with the lowercase SHA-256 of its own connector token, and `tlsCertPem` with its self-signed certificate. That certificate uses the Host ID as its DNS subject alternative name. Gateway pins the certificate for both native HTTP and WebSocket and seals the DSH browser credential before storing it.

Configure DSH to advertise that Host's HTTPS origin and add its authority as a trusted Host. Keep the native listener on HTTP at `127.0.0.1`. Install an owner-only `mobile-remote.json` under the Studio data directory (`$AGENTKIT_HOME/studio` or `~/.agentkit/studio`). It contains `hostId`, `hostOrigin`, `portalOrigin`, `tokenFile`, `tlsKeyFile`, and `tlsCertFile`. Relative paths resolve from the registration file. The token and key files are private to the local user. An optional `relayOrigin` selects a separate Relay control origin, such as a loopback DEV port forward. The isolated DEV launcher also accepts `--mobile-remote-config <file>`.

Open **设置 → 远程连接 → 手机远控** in the local Studio owner session. Turn on **开启手机远控**, wait for the Relay to connect, then select **生成手机配对二维码**. Scan the QR code and enter the six-digit code on the same pairing card. Each generation replaces the previous invitation and its confirmation code. Keep the pairing card private. After pairing, add the mobile entry to the phone's Home Screen. **查看配对记录** shows this Studio's device grants and any outstanding QR. The owner can cancel the QR or revoke this Studio's grant for a selected device even while its connector is off. The phone's **解除配对** action clears all grants held by that browser.

Complete pairing in the browser used to add the Home Screen icon. Where available, choose **Open as Web App** on iOS or **Install** on Android. A browser shortcut can also open the same remote controls. Verify both launch types on the phone.

A standalone Web App or a shortcut that opens a different browser can have a different cookie store. On iOS 17.2 and later, WebKit copies login cookies when creating a Web App. The mobile entry can reload the authorized targets from its device cookie with empty `localStorage`. If the icon opens without authorization, return to the browser used to pair. Foreground remote control uses the device grant alone. [WebKit documentation](https://webkit.org/blog/14787/webkit-features-in-safari-17-2/#login-cookies)

For a headless fixture, run the CLI connector with `connect --url <mobile-origin> --host-id <host-id> --port <local-studio-port> --tls-key <private-key-file> --tls-cert <certificate-file>` and `STUDIO_RELAY_TOKEN_FILE`. Generate a native one-time invitation with an owner session and save it to a mode-`0600` file. Use `pair --url <mobile-origin> --host-id <host-id> --invitation-file <private-file> --output <new-url-file> --confirmation-output <new-confirmation-file>` with the same connector credential. This writes the two-minute URL and the confirmation code to separate mode-`0600` files.

## Accept the remote workflow on a phone

Use an isolated Studio Host, the dedicated mobile entry, and a private DSH Native Agent whose owner has authorized the test. Use test sessions and limit approval commands to a marker in the test workspace.

1. Turn off Wi-Fi and pair both targets over mobile data in the same phone browser. If testing the Home Screen icon, open the entry from that icon and verify that both paired targets are available. Record the phone platform, browser, and launch mode.
2. Send a message from the phone to the local Studio. Confirm that the phone and desktop display the same message and reply in the same session. Record its session ID.
3. Quit the isolated Studio or turn off its Connector. From the same phone entry, open a cloud session and send one message. A link in the form `/#cloud=<agent-id>&session=<session-id>` opens the exact existing session after checking the device grant. Verify that the native DSH connection and the cloud reply arrive while the Studio is offline. Record the cloud session ID and the single `RunAgent` invocation ID.
4. Run two approval tests in sequence from the authorized cloud owner session while the isolated Studio is offline. On the phone, choose **允许一次** for the first. Once that run settles, start the second run and wait for its prompt. Turn off mobile data for 45 seconds with Wi-Fi still off, then reconnect and choose **拒绝** on the original prompt. Check the same run ID, interaction ID, and pending revision before and after reconnecting. Confirm that the owner session reflects both decisions, the approved tool ran once, and the rejected tool never ran. Check that reconnecting did not submit another `RunAgent`.
5. Restore the isolated Studio and reopen the original local session from the phone. Confirm the original reply is still visible on both screens. With two registered test Hosts, verify that access to each needs its own grant. Revoke one grant and confirm the other remains usable.

Keep the cellular connection confirmation, timestamps, session and run IDs, decision receipts, and desktop readback with the acceptance record. Keep pairing URLs, confirmation codes, and cookies out of saved evidence. Record browser rehearsals and real phone runs separately.
