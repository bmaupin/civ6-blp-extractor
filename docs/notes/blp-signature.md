# BLP signature

## Encrypted section

- 0x48 - 0x147
- 128-byte data transformed into a 256-byte RSA block using PKCS#1 v1.5 padding.

## Signature

- 0x148 - 0x247

#### Generate signature

1. Get package data offset starting at byte 0x08 of BLP
1. Get package data size starting at byte 0x0c of BLP
1. Get first 0x148 bytes of BLP
1. Append bytes starting at package data offset plus package data size
1. Sign with private mod key
1. Write to bytes 0x148 - 0x247

#### Validate signature

1. Get package data offset starting at byte 0x08 of BLP
1. Get package data size starting at byte 0x0c of BLP
1. Get first 0x148 bytes of BLP
1. Append bytes starting at package data offset plus package data size
1. Sign with public mod key
   - Available at offset 0x4377230 in `Civ6`
1. Verify that matches bytes 0x148 - 0x247
