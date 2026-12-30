# Third-party notices

- **Mumble logo** (`public/icons/mumble.svg`): from the Mumble theme, released into the public domain (Unlicense). See `public/icons/LICENSE-mumble-theme.txt`.
- **Mumble protocol:** message and field numbers follow `Mumble.proto` from the Mumble project (BSD-3-Clause). The encoder and decoder here are an independent implementation.
- **`ws`:** MIT licence (installed with npm, not vendored).
- **Country IP lists:** downloaded at runtime from ipdeny.com (only when `blockedCountries` is set). They're not included in this repository.


## Theme fonts

- [Share Tech Mono](https://github.com/google/fonts/tree/main/ofl/sharetechmono) by Carrois Type Design, [Orbitron](https://github.com/google/fonts/tree/main/ofl/orbitron) by the Orbitron Project Authors, and [VT323](https://github.com/google/fonts/tree/main/ofl/vt323) by the VT323 Project Authors are bundled from the [reference panel](https://github.com/AgitationSkeleton/stellarium-votv-signalsim-panel). Each is distributed under the SIL Open Font License 1.1. See [Share Tech Mono](public/fonts/sharetechmono-OFL.txt), [Orbitron](public/fonts/orbitron-OFL.txt) and [VT323](public/fonts/vt323-OFL.txt).
- [TempleGrid](public/fonts/TempleGrid.txt) contains public-domain FreeDOS printable ASCII glyphs converted to TrueType from TempleOS FontStd.HC.

## Fire backgrounds

The unmodified animated GIFs are from [REDchanit](https://github.com/AgitationSkeleton/agitationskeleton.github.io) (fire.gif) and [Vio's Arcade](https://github.com/AgitationSkeleton/viosarcade) (purplefire.gif).

## Silk and optional VoxTalk integration

- [Silk 1.3](https://www.famfamfam.com/lab/icons/silk/) by Mark James, [CC BY 2.5](https://creativecommons.org/licenses/by/2.5/). Unmodified icons from [legacy-icons/famfamfam-silk](https://github.com/legacy-icons/famfamfam-silk/tree/d6056f5c28e46c28403888ab7c013aced3928ec8). See [original notice](public/icons/silk/LICENSE.txt).
- [VoxTalk](https://github.com/AgitationSkeleton/voxtalk) source is MIT licensed. Optional locally installed assets include AT&T FlexTalk and the BSD-licensed v86 emulator. The installer preserves the upstream notices. These assets are outside the generic repository's license.


## Optional Software Automatic Mouth

The build adapter targets [Sebastian Macke's C adaptation of SAM](https://github.com/s-macke/SAM). Upstream provides no specific open-source license for the synthesizer. The external C sources and compiled engine are excluded from this repository.
