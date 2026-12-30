# Changelog

## [1.2.8](https://github.com/mirkolenz/bearchat/compare/v1.2.7...v1.2.8) (2026-12-30)

### Bug Fixes

* **chat:** keep chats open until they are saved ([2ca592f](https://github.com/mirkolenz/bearchat/commit/2ca592f069c175fd96b4b6c404ed6d2da1301141))
* **threads:** keep unreadable messages and chats ([7336be1](https://github.com/mirkolenz/bearchat/commit/7336be10d7b5bb2d98fa693a57edd2ab4cddcc6b))

## [1.2.7](https://github.com/mirkolenz/bearchat/compare/v1.2.6...v1.2.7) (2026-12-29)

### Bug Fixes

* **a11y:** name pickers by value and keep focus on deletion ([b635f3f](https://github.com/mirkolenz/bearchat/commit/b635f3fe41ab79e829964a539d4a437bf3ffbca2))
* **auth:** send login token as standard bearer token ([e04d504](https://github.com/mirkolenz/bearchat/commit/e04d50432666f8d135aa2668025fc290d428fc05))
* **connection:** reject redirects of inference server ([22792e1](https://github.com/mirkolenz/bearchat/commit/22792e19aa2cfe08be4b25c50efd94f6c102258a))
* **markdown:** remove links from diagrams ([1cfc737](https://github.com/mirkolenz/bearchat/commit/1cfc737b97e193d54be55bb302d23384f520803d))
* **mcp:** recognize only loopback addresses as local ([b4a424b](https://github.com/mirkolenz/bearchat/commit/b4a424b737a59089cc2e299ff259f3be76e5b1db))
* **nix:** keep sessions for one week by default ([ab4e167](https://github.com/mirkolenz/bearchat/commit/ab4e1670972713571bb4ed0e950989851c168e54))
* **nix:** serve app locally with nix run ([1e20768](https://github.com/mirkolenz/bearchat/commit/1e2076838641111b825c8fb348512ab2c8f464e4))
* **nix:** use session cookie only for requests of scripts ([a860bb7](https://github.com/mirkolenz/bearchat/commit/a860bb754db43c87a3785f37bd33dfe76d7c296d))
* **nix:** withhold session cookie from other services of host ([8ed1294](https://github.com/mirkolenz/bearchat/commit/8ed12946d483dfa024a391d50145ba9fadd00137))
* **sidebar:** allow opening chats in new tabs ([68025e5](https://github.com/mirkolenz/bearchat/commit/68025e54d1ead39efc689e67ce214cea9f3f5f8b))
* **speech:** read aloud with on-device voices only ([97c80a2](https://github.com/mirkolenz/bearchat/commit/97c80a2f95499066ad976fc63ad3e7d8ef6c2263))
* **speech:** report dictation failures and show preparation ([a4d3991](https://github.com/mirkolenz/bearchat/commit/a4d3991826095c9de91d019092168f4b9f050bcb))
* **threads:** deny pending approvals of imported chats ([17c7454](https://github.com/mirkolenz/bearchat/commit/17c74543df4a8400081e0183597705c9f655f387))
* **threads:** keep URLs of MCP servers out of exports ([183e550](https://github.com/mirkolenz/bearchat/commit/183e550946cb74481ee491182d4aa24e291ce95b))
* **threads:** reject imports with remote files in steered messages or reasoning ([6611b9a](https://github.com/mirkolenz/bearchat/commit/6611b9a258641e26ff1fa89c1f3a47a3534abfba))
* **tools:** show complete input while approval is pending ([ce19a1d](https://github.com/mirkolenz/bearchat/commit/ce19a1df9a82578564b4b7cb446af2deb39da0aa))

### Performance Improvements

* **chat:** render message field only when its inputs change ([020269f](https://github.com/mirkolenz/bearchat/commit/020269f5e275c5410ab6d15d80bbd845da5b4a82))

## [1.2.6](https://github.com/mirkolenz/bearchat/compare/v1.2.5...v1.2.6) (2026-12-28)

### Bug Fixes

* **markdown:** scroll chat when swiping over diagrams ([45fbd95](https://github.com/mirkolenz/bearchat/commit/45fbd95dd56ec4a49a69f57356c2d0027bd15ce9))

## [1.2.5](https://github.com/mirkolenz/bearchat/compare/v1.2.4...v1.2.5) (2026-12-15)

### Bug Fixes

* **agents:** show calls while their input streams ([7b044a2](https://github.com/mirkolenz/bearchat/commit/7b044a2d82f664a458c07ab9d9a5c4b1e6929bde))

## [1.2.4](https://github.com/mirkolenz/bearchat/compare/v1.2.3...v1.2.4) (2026-12-14)

### Bug Fixes

* **mcp:** edit servers in place and check their connection ([a642916](https://github.com/mirkolenz/bearchat/commit/a642916de78d0393d8d4109e0f8fac97ad1ee316))
* **mcp:** explain why https pages block http servers ([168a120](https://github.com/mirkolenz/bearchat/commit/168a12004aa182e1d68373b92f11779d6657e6bd))
* **mcp:** reach http servers on local network from https pages in chromium ([770399a](https://github.com/mirkolenz/bearchat/commit/770399a437b8619c9003e5d542034218caa48061))

## [1.2.3](https://github.com/mirkolenz/bearchat/compare/v1.2.2...v1.2.3) (2026-12-14)

### Bug Fixes

* **mcp:** allow http servers on any host ([3f37de9](https://github.com/mirkolenz/bearchat/commit/3f37de93c113ed9f222d33b59357627d04cf063b))

## [1.2.2](https://github.com/mirkolenz/bearchat/compare/v1.2.1...v1.2.2) (2026-12-11)

### Bug Fixes

* **mcp:** harden requests to servers of all protocol revisions ([d460d1e](https://github.com/mirkolenz/bearchat/commit/d460d1e8fbc9801843d6bc02e3be3c7024ec5cb3))
* **mcp:** pin tool definitions and ask before running changed tools ([a443707](https://github.com/mirkolenz/bearchat/commit/a443707b85e001606f00891c2624450946c6dfe6))
* **mcp:** send header with key to servers that need one ([765d6ee](https://github.com/mirkolenz/bearchat/commit/765d6eee8e8c16550d6c03bc157423ef0334ab64))

## [1.2.1](https://github.com/mirkolenz/bearchat/compare/v1.2.0...v1.2.1) (2026-12-10)

### Bug Fixes

* **chat:** defer reply metadata so pending and failed requests add no empty reply ([752b546](https://github.com/mirkolenz/bearchat/commit/752b546086d13038ecc9028fd293290974b6f981))
* **chat:** save chats when requests start and after tool steps ([82d3959](https://github.com/mirkolenz/bearchat/commit/82d3959c22573611048bcfedffa4de393280434a))

## [1.2.0](https://github.com/mirkolenz/bearchat/compare/v1.1.0...v1.2.0) (2026-12-09)

### Features

* **chat:** add subagents, Agent Skills, task lists and interactive questions ([581cd2a](https://github.com/mirkolenz/bearchat/commit/581cd2a63c4035b28d98e0fadafdea7b9bae8428))
* **chat:** steer running replies with queued messages ([ab0468f](https://github.com/mirkolenz/bearchat/commit/ab0468f38376f1d5b653492ce4b8c5b5c5840340))
* **chat:** summarize conversation once context fills up ([85ab7b6](https://github.com/mirkolenz/bearchat/commit/85ab7b63fe4a092705e437249ce152e673e59a69))
* **files:** expand and collapse all folders, move files by keyboard and select by touch ([bf01a39](https://github.com/mirkolenz/bearchat/commit/bf01a39f31f4b72024c3c2376411a59154d010aa))
* **files:** organize folders with drag and drop and import ZIP archives ([d76c3ad](https://github.com/mirkolenz/bearchat/commit/d76c3adc8f66c45b29084cd6189da1a7ebe82821))
* **python:** run code statelessly in fresh interpreters ([b967315](https://github.com/mirkolenz/bearchat/commit/b967315c37fd28ecb2997d34e05f7f851b68331d))
* **settings:** configure allowed reasoning levels per model ([ba93e25](https://github.com/mirkolenz/bearchat/commit/ba93e2574cd82d242bb8dc454769ea9540a635c5))
* **uploads:** skip clutter of operating systems and version control ([10b45d8](https://github.com/mirkolenz/bearchat/commit/10b45d876d0295315ba8ba6f8c5427b781d0b04c))

### Bug Fixes

* **chat:** keep replies running when switching chats and explain failures and stops ([2112157](https://github.com/mirkolenz/bearchat/commit/2112157fc9269c9ec1b4e759282413530f7e5e47))
* **chat:** settle tool calls inside agent replies ([45c7968](https://github.com/mirkolenz/bearchat/commit/45c7968c5be6885a4527192d654b659ad3055aac))
* **python:** isolate each subagent's Python state ([ace99f0](https://github.com/mirkolenz/bearchat/commit/ace99f0d268d54ba0724ddb3ec261bf5bf08efee))
* **uploads:** keep successful files and report all failures ([0dbea64](https://github.com/mirkolenz/bearchat/commit/0dbea64cbeed698447eeaebd6470636698df9ad7))

### Performance Improvements

* **chat:** sample agent reply updates ([1e93b3d](https://github.com/mirkolenz/bearchat/commit/1e93b3d35627b01033e8b1e83395f15d12f2e658))
* **files:** batch change updates and open upload folders once ([059e29b](https://github.com/mirkolenz/bearchat/commit/059e29ba97b33fde10a90c6bf01f47c67e1dd8ab))
* **python:** raise worker pool to four ([507493e](https://github.com/mirkolenz/bearchat/commit/507493e22385129a59a543fdc1dada4bb0db8c61))

## [1.1.0](https://github.com/mirkolenz/bearchat/compare/v1.0.9...v1.1.0) (2026-12-07)

### Features

* translate interface to german based on browser language ([4f55d25](https://github.com/mirkolenz/bearchat/commit/4f55d25a80d826b2657832589022517fdc73ad5c))

### Bug Fixes

* show readable validation errors ([f128185](https://github.com/mirkolenz/bearchat/commit/f12818504aaf2751486312052cdcebeba1b6e2e8))

## [1.0.9](https://github.com/mirkolenz/bearchat/compare/v1.0.8...v1.0.9) (2026-12-01)

### Bug Fixes

* make running trace steps more visible ([e817880](https://github.com/mirkolenz/bearchat/commit/e817880c3e279e577b6510f395c9d0bf0723ef47))

## [1.0.8](https://github.com/mirkolenz/bearchat/compare/v1.0.7...v1.0.8) (2026-11-26)

### Bug Fixes

* **python:** mention statistics module in tool description ([56892e1](https://github.com/mirkolenz/bearchat/commit/56892e1d2a1033ec60729847f8c7d090fb7af1d3))
* show logo on login, failure page, sidebar and empty chat ([65a17ee](https://github.com/mirkolenz/bearchat/commit/65a17eebac9fb5a6ac402c7ae5a926ddad5e7f9c))

## [1.0.7](https://github.com/mirkolenz/bearchat/compare/v1.0.6...v1.0.7) (2026-11-25)

### Bug Fixes

* **nix:** cache only successful asset responses ([133126d](https://github.com/mirkolenz/bearchat/commit/133126d1785153f5862206289011f4d7ee5f7a21))
* **nix:** keep headers on missing asset responses ([78e58bc](https://github.com/mirkolenz/bearchat/commit/78e58bcf4883a27bd1ae5351f94c970b3f481811))
* reload once when chunks of previous build are missing ([aded8e9](https://github.com/mirkolenz/bearchat/commit/aded8e9b65feb7100aff6e93bde522f40222c4d4))

## [1.0.6](https://github.com/mirkolenz/bearchat/compare/v1.0.5...v1.0.6) (2026-11-25)

### Bug Fixes

* disable zod jit to avoid csp eval violation ([2a908d8](https://github.com/mirkolenz/bearchat/commit/2a908d8af9839214458e13151f282f22a0e99aaa))

## [1.0.5](https://github.com/mirkolenz/bearchat/compare/v1.0.4...v1.0.5) (2026-11-25)

### Bug Fixes

* **nix:** add option to redirect the root to bearchat ([4a3e8df](https://github.com/mirkolenz/bearchat/commit/4a3e8dfc996d464673c23018806edd1cf03020ce))
* **nix:** normalize slashes of path options ([628bb43](https://github.com/mirkolenz/bearchat/commit/628bb43144e2e70c5019329e2c54dba9cf36d460))

## [1.0.4](https://github.com/mirkolenz/bearchat/compare/v1.0.3...v1.0.4) (2026-11-24)

### Performance Improvements

* **convert:** preload document converter once files are about to be added ([23f791d](https://github.com/mirkolenz/bearchat/commit/23f791db17099f7ee17fd9e86aecdabd6a1eac2c))
* **nix:** serve build precompressed with brotli ([ce15ecf](https://github.com/mirkolenz/bearchat/commit/ce15ecfca8dd4abfd56776c4da90b66f4ff9fed0))
* **python:** preload sandbox at app start ([70e9d37](https://github.com/mirkolenz/bearchat/commit/70e9d3793ce695a3439f1cabe7432fcc33dd924a))

## [1.0.3](https://github.com/mirkolenz/bearchat/compare/v1.0.2...v1.0.3) (2026-11-23)

### Bug Fixes

* **app:** name browser tab after shown chat ([882e7cb](https://github.com/mirkolenz/bearchat/commit/882e7cb1e391f0ee2ca89e501644748790073e48))
* **route:** leave chat once it is deleted, also from other tabs ([e7ff37c](https://github.com/mirkolenz/bearchat/commit/e7ff37c720161706866d9d2b271eafb722d6dd02))
* **sidebar:** add bulk delete, export and download for chats and files ([354dc20](https://github.com/mirkolenz/bearchat/commit/354dc209dde9f1af6116dfa1df79c15f7e4b7b6b))
* **sidebar:** close mobile sidebar on every navigation ([151f7b2](https://github.com/mirkolenz/bearchat/commit/151f7b25b1e7f24e1b43a12d5f83fd3a551e412c))

## [1.0.2](https://github.com/mirkolenz/bearchat/compare/v1.0.1...v1.0.2) (2026-11-23)

### Bug Fixes

* **blobs:** keep only unsaved blobs in memory ([03e3eab](https://github.com/mirkolenz/bearchat/commit/03e3eab9c7a64b865aa0a28f78c15052c8eabdc2))
* **chat:** settle unfinished tool calls of stopped replies ([8041fc9](https://github.com/mirkolenz/bearchat/commit/8041fc9f5aa2bb3e56f9ac61d8604ddc0b77801d))
* **connection:** reject server URLs with query or fragment ([4398dcc](https://github.com/mirkolenz/bearchat/commit/4398dccf697388120e5c0474608f8f49b0c8a6cd))
* **connection:** time out model listing so startup cannot stall ([8e0ff11](https://github.com/mirkolenz/bearchat/commit/8e0ff118692b2b984d0a82d10651752d93bfaacc))
* **convert:** keep downscaled images at least one pixel wide ([5273072](https://github.com/mirkolenz/bearchat/commit/527307291a0240bcdaacc41c92db1494fa0d9c4e))
* **logo:** redesign as bear-shaped chat bubble ([1b552a3](https://github.com/mirkolenz/bearchat/commit/1b552a3703ee9d018a8fad8877fb210619ba561f))
* **mcp:** bind tool approvals to requesting server ([4f7a278](https://github.com/mirkolenz/bearchat/commit/4f7a2783ba501a9ebec215f47a456bec58ee5526))
* **mcp:** dismiss input requests once their tool calls end ([14bf072](https://github.com/mirkolenz/bearchat/commit/14bf0724e95c3336112deb9f37e6048341ef63fc))
* **mcp:** enforce selection limits in input forms ([f44c092](https://github.com/mirkolenz/bearchat/commit/f44c0920c624907f6041934561c714ab750a18a4))
* **mcp:** report tool results with error flag as failures ([13b6396](https://github.com/mirkolenz/bearchat/commit/13b639680311efcf0fc7f677445025c8319330cd))
* **mcp:** skip tool listing for servers without tools ([fca80ef](https://github.com/mirkolenz/bearchat/commit/fca80efd85fac95ab98bbdae5d8ce3006ef5d5f4))
* **pwa:** make app installable with rendered icons ([4265409](https://github.com/mirkolenz/bearchat/commit/4265409c4611943f2f995a44c73a849f50157064))
* **python:** keep chat state and run stored scripts ([ee0da2c](https://github.com/mirkolenz/bearchat/commit/ee0da2ce12610044f328f892ce52c3992619bd4c))
* **sidebar:** hide sign-out for fixed server without token ([d8d32d2](https://github.com/mirkolenz/bearchat/commit/d8d32d202403baa30f38c1908c626182130ac55d))
* **threads:** continue in fork when another tab saved chat ([b095a8c](https://github.com/mirkolenz/bearchat/commit/b095a8c4e43e2198cc5f0c267f9a2ac13c80c0a5))
* **tools:** describe all tool parameters ([7cf0388](https://github.com/mirkolenz/bearchat/commit/7cf0388b328f7f723a57c6a55cd68f8ce4b26a71))

## [1.0.1](https://github.com/mirkolenz/bearchat/compare/v1.0.0...v1.0.1) (2026-11-21)

### Bug Fixes

* **chat:** follow streaming replies ([69c5818](https://github.com/mirkolenz/bearchat/commit/69c581819982ec7be3e8c63dabebee93c1699c8e))

## 1.0.0 (2026-11-21)

### Features

* add chat search and file tools, document conversion and blob storage ([68337a2](https://github.com/mirkolenz/bearchat/commit/68337a2573cbfa8105b9f395651dd2988e7f740f))
* add data section with export, import and reset to settings, sign-in and startup failure ([adb8a90](https://github.com/mirkolenz/bearchat/commit/adb8a905f7a0454ac19786731c97e0c3153d4caa))
* initial commit ([f343d7e](https://github.com/mirkolenz/bearchat/commit/f343d7e3090cc6ecfb8765c7b2040c97dd591d93))
* support phones, tablets and desktops with touch-sized controls and keyboard-aware layout ([b361cb8](https://github.com/mirkolenz/bearchat/commit/b361cb827c48ffe44fa8975c461ea44bc8a8bbfc))

### Bug Fixes

* **chat:** number converted uploads and apply edits to current chat state ([054c4eb](https://github.com/mirkolenz/bearchat/commit/054c4eba1f09bf334abe217a2109dd36f175a5e4))
* **mcp:** relist expired tools, keep structured content and send date-times with offset ([1bfcb8f](https://github.com/mirkolenz/bearchat/commit/1bfcb8f00e42e1949c1278331ee7a52aca3b00e5))
* reload on sign-out, apply default model and load temporal for startup failure ([dd3626e](https://github.com/mirkolenz/bearchat/commit/dd3626ed08c28e65610cd8b48b942a69f0efc8ed))
* **route:** stop intercepting page reloads ([5618b01](https://github.com/mirkolenz/bearchat/commit/5618b01ddaaaa8d3b86d4ef6042d51d01ae9d687))
* **threads:** check revisions on save, deny imported approvals and validate chat ids ([739266e](https://github.com/mirkolenz/bearchat/commit/739266e8a6bb672313e4889d148b1fcc8dbc0bea))

### Performance Improvements

* lazy-load markdown, memoize chat rendering, save chats incrementally and harden mcp ([31fceb1](https://github.com/mirkolenz/bearchat/commit/31fceb17e8ea2f2a0c118d28ab034ef21c8b811c))
