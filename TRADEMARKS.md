# Trademark Policy & Third-Party Brand Notices

Usagii's source code is licensed under the [MIT License](LICENSE). **The MIT License does not grant any rights to project trademarks, trade names, or logos.** This policy explains how the Usagii brand may and may not be used, and clarifies the status of third-party trademarks referenced in the codebase.

---

## 1. Usagii Marks

The following are marks of the Usagii project ("Usagii Marks"):

- The name **Usagii** (and stylized variants)
- The **Usagii logo and app icon** (the bunny-and-moon emblem in `src-tauri/icons/`)
- The package namespace `@usagii/*` and desktop identifier `app.usagii.desktop`

### Permitted Uses (No Prior Permission Required)

You may use the Usagii name in plain text without prior written permission for:

- **Truthful reference and commentary:** Describing, reviewing, teaching, or writing articles, videos, or documentation about Usagii.
- **Compatibility statements:** Stating truthfully that your plugin, theme, skill, or tool works with Usagii (e.g., *"Theme for Usagii"* or *"Compatible with Usagii"*), provided you do not imply official endorsement.
- **Unmodified source/binary redistribution:** Redistributing unmodified builds compiled directly from official Usagii release tags, with all copyright and license notices intact.

### Uses That Require Rebranding or Permission

Without prior written permission, you may **not**:

- Distribute **modified builds or forks** under the name "Usagii" or using the Usagii app icon/logo. If you fork Usagii and ship your own build, change the product name, application identifier (`identifier` in `src-tauri/tauri.conf.json`), and app icons so users can clearly distinguish your build from official Usagii releases.
- Use the Usagii Marks as part of your own product name, company name, domain name, or social media handle in a way that suggests official affiliation or endorsement (e.g., avoid *"Usagii Pro"* or *"Official Usagii Cloud"*).
- Alter, distort, or re-use the Usagii logo as the primary branding of another project.

If you have a question about a specific use, please open an issue in the repository to ask the maintainers.

---

## 2. Third-Party Trademarks

Usagii integrates with and identifies numerous third-party developer tools, AI model providers, and CLI harnesses for user convenience and interoperability.

**Usagii is an independent open-source project and is not affiliated with, endorsed by, sponsored by, or officially connected to any of the companies or projects listed below.**

All third-party product names, service names, logos, and icons are the property of their respective owners, including (without limitation):

- **Anthropic** and **Claude** / **Claude Code** — trademarks of Anthropic, PBC
- **OpenAI**, **ChatGPT**, and **Codex** — trademarks of OpenAI OpCo, LLC
- **Google**, **Gemini**, **Gemini CLI**, **Vertex AI**, and **Antigravity** — trademarks of Google LLC
- **GitHub** and **GitHub Copilot** — trademarks of GitHub, Inc.
- **Microsoft**, **Windows**, **Edge WebView2**, **VS Code**, and **WSL** — trademarks of Microsoft Corporation
- **Amazon Web Services** and **Amazon Bedrock** — trademarks of Amazon.com, Inc. or its affiliates
- **Cursor** — trademark of Anysphere, Inc.
- **xAI** and **Grok** — trademarks of X.AI Corp.
- **DeepSeek** — trademark of Hangzhou DeepSeek Artificial Intelligence Basic Technology Research Co., Ltd.
- **Mistral AI** — trademark of Mistral AI
- **Groq** — trademark of Groq, Inc.
- **OpenRouter** — trademark of OpenRouter, Inc.
- **Moonshot AI / Kimi** — trademark of Beijing Moonshot Technology Co., Ltd.
- **Alibaba / Qwen** — trademarks of Alibaba Group Holding Limited
- **Block / Goose** — trademarks of Block, Inc.
- **Nous Research / Hermes** — trademarks of Nous Research
- **Ollama**, **LM Studio**, **Aider**, **OpenCode**, **Pi**, and **Tauri** — trademarks of their respective owners

Bundled SVG icons in `packages/ui/src/assets/provider-icons/` are used strictly for nominative identification of the corresponding user-configured provider or CLI harness. Their exact sources and open-source licenses are tracked in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and [`packages/ui/src/assets/provider-icons/PROVENANCE.md`](packages/ui/src/assets/provider-icons/PROVENANCE.md).

If you are a trademark holder and believe a mark or icon is used improperly in this repository, please open an issue or contact the repository maintainers and we will address it promptly.
