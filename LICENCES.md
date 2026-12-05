# Third-party code in GuestMint

GuestMint's own code is original. The two libraries below are vendored
(unmodified) because the studio must work without a build step or a CDN
dependency at call time.

## PeerJS — `assets/js/vendor/peerjs.min.js`

- PeerJS client library (WebRTC wrapper), https://peerjs.com
- Copyright the PeerJS contributors.
- Licence: MIT.
- Used to connect the two browsers through the free PeerJS Cloud broker
  (`0.peerjs.com`). Media flows peer-to-peer; the broker only introduces
  the browsers.

## QRCode — `assets/js/vendor/qrcode.min.js`

- The `qrcode` JS library browser bundle (QR code generation),
  https://github.com/soldair/node-qrcode
- Copyright Ryan Day and contributors.
- Licence: MIT.
- Used only to draw the room invite QR code on the host's screen.
