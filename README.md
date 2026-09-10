# AI Glasses RN panel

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

- Device host: `192.168.169.1`
- Product probe: `GET /app/getproductinfo`
- Media list: `GET /files/media.config`
- Media download: `GET /files/<fileName>`

Downloads are written to `react-native-fs` `DocumentDirectoryPath/AiGlasses`.
Each file is first stored with a `.part` suffix, checked against the reported
content length, and then moved to its final path.

No dependency is declared by this panel. It uses modules already linked by the
host application:

- `react-native-fs`
- `react-native-vector-icons`

## Platform behavior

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
Email:

lihonggang@doit.am

YOUTUBE:

https://www.youtube.com/shorts/5ZQymqnkuNY
