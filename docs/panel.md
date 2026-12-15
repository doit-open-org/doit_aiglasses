# AI Glasses RN panel

## Page layout

### Imported media library

Gallery contains On glasses and Imported destinations. Each successful download
is copied into DocumentDirectoryPath/GlassesLibrary and indexed per host account
and device before gallery/file export can remove its temporary source. Import
completion selects Imported; existing local items remain available offline and
after reopening RN. Local file names are relative in the index so iOS sandbox
root changes do not invalidate it. Source cleanup and lost hotspot lists do not
delete the retained copy. This consumes additional app storage and does not
retroactively recover downloads removed before this feature was installed.

Imported items have photo/video/audio filters, image previews and in-page playback
through the host's existing react-native-video. Raw Opus is wrapped through the
existing Ogg helper when previewed; the original local file is preserved. Codec
support still depends on the phone, and missing native player modules or decoding
failures show a message. Closing preview unmounts the player and backgrounding
pauses playback. System album saving and iOS Files export still run as before.

The panel has three persistent destinations: Glasses (connection, battery, ID,
recording/video settings and native OTA), AI companion (JD activation, current
role, recommended/personal roles and role management), and Gallery (existing
Wi-Fi preparation, media filters, import and cancellation). Only Gallery starts
the device hotspot workflow. Device features and download/save behavior remain
available through their existing handlers.

AI role management uses existing JD endpoints for templates, voices, creation,
editing, deletion and multipart avatar uploads. It limits personal roles to 10,
checks ownership before modifying/deleting, and provides 36 existing bajipanel
avatar presets plus the host's already installed react-native-image-picker.
Saving a role does not select it; users select it from the role list. Deletion
requires confirmation. Current role is read back after selection. New AI UI is
contained in src/AiStudio.tsx; no native code or new package is required.
Role editors open immediately while their catalogs load; catalogs are cached
for the current account/session. Template and voice pickers use a virtualized
FlatList with an eight-row initial batch and deferred search. A SafeAreaProvider
inside the native Modal supplies its own bottom inset to keep the Save action
above Android system navigation and the iPhone home indicator.

Operation feedback follows bajipanel's loading/result separation: role changes
show a centered loading HUD; results use a floating toast above bottom navigation
without shifting content. Success dismisses after 2.5 seconds and errors after
8 seconds; both may be dismissed manually. Editor errors stay above its scroll area.
JD failures have AI/internet-specific messages and never use the device hotspot
error fallback. Role rejection logs retain HTTP/business codes without credentials.

RN component names:

- `2026090109340001`
- `AiGlassesPanel` (stable local alias)

The panel follows the host contract used by `baoma`:

- `2000`: close panel
- `2002`: panel ready

## BLE V3 session

The panel uses the existing host third-party BLE bridge and keeps the V3
business protocol in RN:

1. restore or connect the host-provided BLE MAC;
2. discover FF00/FF01/FF02 and request MTU 247;
3. subscribe to FF02;
4. use CAPABILITY as end-to-end Notify readiness proof;
5. verify DEVICE_INFO against the launch advertisement and MAC;
6. run BIND once and persist the 16-byte key in `NativeLocalStorage`;
7. run AUTH after every new BLE connection;
8. set DP32, wait for DP33=2, and read DP34/35/36;
9. use DP36 as the HTTP base URL.

The local key name is `ble_v3_key_<12-hex-device-id>`. The key is never logged
or rendered. Server-side key backup is not implemented because the host does
not currently expose a corresponding endpoint to this panel.

This no-native-change profile requires FF01 to expose **Write only**. If FF01
also exposes Write Without Response, the current Android host will choose the
wrong write mode automatically.

## Device protocol

### JD automatic activation

GET_JD_IDENTITY results are held only in BLE-session memory, with concurrent
callers sharing one request. Disconnect, session stop or OTA restoration clears
them. Failed reads are not cached. JD bot_id lookups are coalesced and cached per
AI MAC/account; disconnect, device/account replacement and reactivation invalidate
the cache, including in-flight results. Role lists and current role are always
fetched from the server; neither is replaced by a cached role response.

After a successful BLE BIND/AUTH, the panel sends GET_JD_IDENTITY (0x05), empty
body, and reassembles the normal FF02 V3 response. RESULT must be 0 and TLVs
1/2/3 must contain a UUID Client-Id, 20-hex CL-Device-Id and 32-hex CL-Device-Key.
An empty success response from legacy firmware fails identity validation and
does not stop ordinary BLE features. Identity keys are not persisted or logged.

The host launch `uid` is used verbatim for the JD account phone. The JD internal
user id is used for code activation. The AI MAC comes from the CL-Device-Id
suffix, not the iOS peripheral UUID. Account/device changes invalidate pending
work. Activation success is cached by device identity, App uid and Client-Id;
failures remain retryable after reconnect or from the settings page.

The JD account flow is adapted from earphoneRN/cloud/jdAccount.js: prepare user,
fetch token, POST /api/ota, activate code; check ownership and transfer when
required. The activation request includes PID and firmware version from device
info. CMD 0x05 does not carry board metadata. The request uses the glasses profile
verified in the provided firmware source: ble-pan / 7014-LCD, chip 7014,
elf_sha256 field 701n and 4 MiB flash. These descriptors must track future board
changes. Per-device identity and keys always come from CMD 0x05.
No voice streaming host is started.

JD role configuration now follows bajipanel: resolve bot_id from the AI MAC,
query /api/role/list with the JD internal user id, read /api/role/bot/{bot_id},
and switch through /api/role/bind using user credentials. Read back the current
role before reporting success. JD role IDs are never written to legacy DP66,
and DP67 reports do not control the JD role selector. Role loading follows
successful activation. Ownership transfer uses bajipanel's management-token
DELETE /api/device/mac/{AI_MAC}; activation retains user credentials and the
existing host App uid convention.

Call recording settings use DP68 BOOL (one byte 0/1). The configuration page
reads it on authentication/reconnection, writes only after user interaction,
and updates the switch after DP_SET succeeds or a DP68 report arrives. DP44
shows general audio recording state (0 idle, 1 recording, 2 saving), not a
call-specific state. DP44 reports update the page; initial load, reconnection,
and manual status refresh read it explicitly because saving may not be reported.
Call recordings use the existing Audio category and HTTP import path.

- Device host: `192.168.169.1`
- Product probe: `GET /app/getproductinfo`
- Media list: `GET /files/media.config`
- Media download: `GET /files/<fileName>`

### Hotspot activity (DP69)

Hotspot preparation waits for DP33=2 with notifications plus one-second DP_GET
polling within its readiness window. A lost/merged report alone no longer causes
an AP timeout. Timeout, explicit device failure and hotspot closure have separate
user messages; logged DP33 state contains no credentials. Gallery preparation
remains busy through the entire readiness wait. Preparation and transfer loading
use the same rounded cards, blue accent and typography as the rest of the panel.

Device HTTP requests share a reference-counted activity lease. After checking
DP33=2, the panel writes DP69 as ENUM with a single byte `1` before starting
HTTP, renews every 30 seconds while requests/downloads remain active, and writes
`0` after the last operation settles (including failure or cancellation).
DP69 writes are serialized. Local album saving and audio packaging/export do
not hold a network lease. DP33 closure notifications invalidate hotspot settings
and cancel an active download; reconnect through the hotspot preparation flow.

On normal page exit, downloads are cancelled and the final idle write is attempted
before stopping the BLE session. If BLE is lost, idle reporting is best effort;
the panel does not reconnect only to send `0`. Firmware owns the 10-minute idle
and 12-minute missing-release timeouts. JavaScript timers cannot guarantee
30-second renewals while the OS suspends the app in the background.

Downloads are written to `react-native-fs` `DocumentDirectoryPath/AiGlasses`.
Each file is first stored with a `.part` suffix, checked against the reported
content length, and then moved to its final path.

No dependency is declared by this panel. It uses modules already linked by the
host application:

- `react-native-fs`
- `react-native-vector-icons`

## Platform behavior

### iOS native OTA return

Type 99 opens the host OTA controller. The navigation spinner clears when the
bridge call settles, independently of upgrade progress. iOS controller navigation
may never change AppState, so after handing off BLE, the first touch on the visible
RN root is consumed to restore the business session once. AppState foregrounding
alone does not resume iOS BLE, because native OTA may still be on top. No timed
reconnect runs over an active native update. A native page-return event would
allow automatic restoration without this first-touch fallback in future.

### Android firmware update

The configuration page uses the existing host type 99 to open native third-party
BLE OTA. It drains device HTTP activity and stops the RN BLE session before
dispatch; the host keeps the RN activity in the back stack while showing the native page. Native
code queries module firmware by the current device PID (channel 0), downloads
and checks the package size, then uses the existing JL OTA SDK on AE00/AE01/AE02.
The page shows progress and terminal results and blocks user Back during update.
Failure, inactivity timeout, or page destruction releases the owned OTA transport.
Returning from the native page resumes RN, clears old GATT state and performs
normal connection/AUTH; no binding key is erased. The OTA navigation timeout is
ignored while the native page is in front, so it cannot restart V3 during OTA.

Requires the updated app.cozylife.app Android host. An old host with no type 99
handler for third-party BLE will not open OTA. SDK device authentication and
reconnect use the host's existing OTAManager defaults (device authentication on,
SDK reconnect); verify those against glasses firmware before release. This entry
updates the Jieli chip only, not V821. No new OTA event protocol is introduced.

Android opens the full system Wi-Fi settings screen with
`android.settings.WIFI_SETTINGS`. When the app becomes active again, the panel
checks the glasses automatically.

iOS supports device probing and downloads. Public iOS APIs do not expose a
general Wi-Fi picker deep link, so this version asks the user to connect in
Settings > Wi-Fi and checks again when the app becomes active. The host
`Info.plist` must contain `NSLocalNetworkUsageDescription` and allow local HTTP.

Once the device SSID and passphrase contract is fixed, an iOS native bridge can
use `NEHotspotConfigurationManager` for a user-approved join flow.

## Source verification

Protocol utilities can be checked without building the host app:

```powershell
npm test
```
