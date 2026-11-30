# BLP files

## References

#### Civ 6 BLP files

- [Civilization VI GameCore reference | BLP](https://cru121.github.io/civ6-gamecore-reference/exetypes/blp.html)
- [Information on Header, Package Headers, Pointer Fixup, Type Information, Strings](https://civ6.fandom.com/wiki/BLP)
- [Script for extracting leader images from BLP files](https://github.com/flat-arther/Civ-VI-Accessibility-Integration/blob/HEAD/scripts/Extract-LeaderImages.py)
- [CIVBLP texture packages: extracting the game's UI icons](https://github.com/MalTeeez/civ-6-map-viewer/blob/HEAD/docs/blp-icon-extraction.md)
- [Tools for generating BLP textures](https://github.com/Kocmoca/Civ6TextureTools)

#### Civ 7 BLP files

Civ 7 uses a newer version of the BLP package format; these are only for reference

- https://github.com/ghost-ng/blp-studio/wiki/BLP-101
  - This page explains what BLP files are, how they relate to SHARED_DATA and the Civilization VII game engine, and how assets flow from disk into the running game.
- https://github.com/ghost-ng/blp-studio/wiki/Resources
  - A curated collection of external references, tools, and documentation relevant to BLP Studio and Civilization VII modding.
- https://github.com/ghost-ng/blp-studio/wiki/Technical-Specs
  - Deep-dive reference for the internal structures and binary formats behind Civilization VII's asset packaging system.
- https://github.com/ghost-ng/blp-studio/wiki/BLP-Format-Specification
  - BLP Format Specification used for Civ 7 BLP files

## Notes

#### Header

- `0x00`: Magic string (`CIVBLP`)
- `0x08`: packageDataOffset (uint32) - offset to package data section
- `0x0c`: packageDataSize (uint32) - size of package data in bytes
- `0x10`: bigDataOffset (uint32) - offset to BigData section (embedded assets)
- `0x14`: bigDataCount (uint32) - number of assets in BigData section
- `0x18`: fileSize (uint32) - total BLP file size
- `0x38`: GUID matching dlc
- `0x48` - `0x147`: RSA-encrypted data
- `0x148` - `0x247`: RSA signature
