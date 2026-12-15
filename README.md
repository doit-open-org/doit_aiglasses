# DOIT AI Glasses

[中文](README_zh.md)

Use the BLE V3 control channel to read battery level, change camera settings and request the glasses’ Wi-Fi hotspot. Pictures, video and audio travel over HTTP. This repository contains the full CozyLife React Native panel and the transport-independent packet codec.

## Connect and read the battery

1. Discover service **FF00**. Subscribe to **FF02** notifications before writing to **FF01**. These short UUIDs use the standard Bluetooth base UUID.
2. Send CAPABILITY (`0x02`), then DEVICE_INFO (`0x01`). Check the protocol version and device identity. For an unbound device send BIND (`0x10`) and securely store the returned 16-byte key under the device ID. On reconnect send AUTH (`0x11`) with that key.
3. Send DP_GET (`0x21`) for DP1. Below is a complete single-fragment FF01 write with packet ID 0 and request sequence 1. Reassemble FF02 responses, match the command and sequence, check the result, then decode the returned DP. A battery value of 80 means 80%.

```text
C0 00  30 21 01  01 00 01 01
```

The first two bytes are the fragment header. The next three encode V3/request, command and sequence. The body is a TLV with tag 1, a two-byte big-endian length and the requested DP ID. For DP_SET (`0x20`), each unit contains ID, type, two-byte big-endian length and value. FF02 also carries unsolicited DP_REPORT (`0x22`) and EVENT (`0x60`). Use the codec for fragmentation at the negotiated MTU and for response parsing.

## Common hardware operations

| DP | Operation |
|---|---|
| 1 / 11 | Read battery percentage / firmware version |
| 64 / 65 | Select normal or time-lapse video / time-lapse scene |
| 68 / 70 | Toggle automatic call recording / select camera power mode |
| 71 / 72 / 73 | Read Classic Bluetooth, PAN connectivity and traffic status |
| 74 | Write panel mode after authentication (ENUM, basic 0, full 1) |

## Import media

Write DP32 = 1 (ENUM), wait for DP33 = 2, then read DP34–38 for the SSID, password, HTTP base URL, security and BSSID. After joining, request `/app/getproductinfo` and `/files/media.config` under that base URL. Download files from `/files/<filename>`. Event ID `0x0C` signals a hotspot client joined. Verify reachability with HTTP. During HTTP work write DP69 = 1, renew every 30 seconds, then write 0 after all requests finish. Downloading can remove the file from the glasses.

## Source and tests

Start with the [packet codec](src/utils/v3Protocol.js), [BLE session](src/services/v3BleSession.js), [HTTP client](src/services/glassesApi.js) and [panel integration notes](docs/panel.md). Run `npm test` with Node.js from the repository root. The interactive panel uses the CozyLife native host. Privileged cloud ownership transfers require a separately configured management service.

---

## Contact
Shop:

https://www.doiting.com/product/ai-glasses/

Email:

lihonggang@doit.am

YOUTUBE:

https://www.youtube.com/watch?v=EB-SmDFRYO4

WeChat:

![WeChat](wx.jpg)


