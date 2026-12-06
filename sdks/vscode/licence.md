# Ellmgate licence

Copyright (c) 2025–2026 VINDCOM. All rights reserved.

Ellmgate is **fair-code** software. The core Ellmgate platform is available under the **Ellmgate Fair-Code License** below. Enterprise-only components are governed by the Ellmgate Enterprise License, which VINDCOM supplies separately.

---

## Scope

Portions of this repository are licensed as follows:

- **Ellmgate Fair-Code License** applies to all source code in this repository **except**:
  - Source on branches other than the default integration branch, unless explicitly stated otherwise.
  - **Enterprise Components**, meaning the Enterprise Edition features, binaries and source that the Licensor supplies separately, including any file under a top-level `ee/` directory and any package or crate whose manifest declares `LicenseRef-Ellmgate-Enterprise`, which are licensed under the **Ellmgate Enterprise License**.
  - The **Ellmgate JavaScript SDK** in `packages/sdk/js` (published as `@ellmgate-ai/sdk`), which is licensed under the **MIT License**, as its package manifest and `LICENSE` file state.
  - Third-party components, which remain under their original licences (see `THIRD_PARTY_LICENSES` and the `THIRD_PARTY_NOTICES.txt` file shipped with each Ellmgate artefact).
- **Product editions** (Community and Enterprise) describe **feature entitlements** activated through the official Ellmgate activation server. They do not replace the copyright licence on the source code.

---

## Ellmgate Fair-Code License

Version 1.0

### 1. Agreeing to these terms

These terms apply as soon as you use, copy, modify or distribute the Software. If you do not accept them, you have no permission to do any of those things.

### 2. What you may do

VINDCOM gives you permission, worldwide and without charge, to use, copy, modify, distribute and make available the Software and works based on it. You may not pass this permission on to anyone else or transfer it, and others do not receive rights from you; anyone who receives the Software gets their permission from VINDCOM under these same terms. The permission is not exclusive and is always subject to section 3.

### 3. Limits on that permission

1. **Who may use it** — Running the Software, and changing it, is allowed solely for:
   - **Internal Business Purposes**;
   - **Personal Use**; or
   - **Non-Commercial Use**.

2. **Passing it on** — You may give the Software to others only free of charge and only for **Non-Commercial Use**, and each recipient must receive these terms with it.

3. **Commercial exploitation** — Unless you have a separate written agreement with the Licensor (the Ellmgate Enterprise License or another commercial agreement), you must **not**:
   - charge a fee, or take any other commercial consideration, for the Software or for a product or service whose value comes **entirely or substantially** from Ellmgate functionality;
   - white-label, rebrand or resell the Software as your own platform product;
   - run the Software, or anything based on it, as a paid multi-tenant or managed service for third parties;
   - remove, change or hide any licensing, copyright or other notice of the Licensor;
   - use the Licensor’s trademarks, except as applicable law and the Licensor’s published brand guidelines allow.

4. **Consulting and support** — You **may** charge for consulting, implementation, customisation, training or support services **about** Ellmgate, as long as you do not break the limits above. Access to Ellmgate itself must not be what you are selling.

5. **Changed copies** — Any copy you have modified must carry a clear statement that you changed it, together with these terms.

### 4. Patents

Where VINDCOM holds patent rights it is able to license, you may make, have made, use, sell, offer for sale, import and have imported the Software under those rights, within the limits in section 3. This does not extend to any patent infringed only because of changes or additions you make.

If you, or an organisation in **Your Group**, claim in writing that the Software infringes a patent or contributes to infringing one, your patent permission ends at once. Where the claim is made by an organisation in Your Group, the patent permission ends for any work you do for that organisation.

### 5. Keeping these terms with the Software

Whenever you give someone all or part of the Software, you must also give them these terms.

### 6. Rights not granted

You receive only the permissions this document states. Nothing here grants any other right by implication or otherwise.

### 7. Losing and regaining permission

Any use that breaks these terms is unlicensed, and your permission under these terms ends automatically when it happens. If VINDCOM tells you about the breach and you stop all of it within **30 days** of receiving that notice, your permission is restored as though it had never ended. This chance is given once: a breach after a restoration ends your permission automatically and for good.

### 8. No warranty and no liability

The Software is supplied **as is**. To the extent the law allows, VINDCOM gives no warranty or condition of any kind, express or implied, and is not liable for any loss or damage that comes from these terms or from the Software, however the claim is framed.

### 9. Meaning of terms

- **“Licensor”** and **“Vindcom”** mean VINDCOM and its affiliates.
- **“Software”** means the Ellmgate platform source code and related materials offered under these terms, not including Enterprise Components.
- **“Enterprise Components”** means the Enterprise Edition features, binaries and source that the Licensor supplies separately, including any file under a top-level `ee/` directory and any package or crate whose manifest declares `LicenseRef-Ellmgate-Enterprise`, licensed under the Ellmgate Enterprise License.
- **“You”** means the person or legal entity relying on these terms.
- **“Your Group”** means the organisation you work for and every organisation that controls it, that it controls, or that shares a controller with it.
- **“Internal Business Purposes”** means using the Software to run, secure or automate work **for your own organisation’s employees, contractors or agents**, and not offering Ellmgate (or a substantially similar platform) to third parties as a commercial product or hosted service.
- **“Non-Commercial Use”** means use whose main purpose is not commercial advantage or payment.
- **“Personal Use”** means use by an individual acting for themselves and not for an organisation.

---

## Allowed and restricted uses (summary)

This summary helps interpret the licence. If there is a conflict, the licence text above controls.

### Allowed without a commercial agreement

- Self-host Ellmgate for your organisation’s internal AI agent management.
- Modify the source for internal use.
- Build integrations, MCP servers, plugins, and skills that connect to Ellmgate.
- Provide paid consulting, implementation, or support **about** Ellmgate for customers, where Ellmgate is not sold or hosted as the commercial product.
- Activate **Community** or **Enterprise** product editions through the official Ellmgate activation server according to published terms.

### Not allowed without an Ellmgate Enterprise commercial agreement

- Selling or licensing a product or service whose primary value is Ellmgate functionality.
- Operating a paid multi-tenant “Ellmgate-as-a-service” platform for external customers.
- White-labelling the admin console or agent stack and marketing it as your own competing platform.
- Using Enterprise Components without a valid Ellmgate Enterprise License.

### Edge cases

- **MSP / IT provider:** Managing Ellmgate **inside a single customer’s environment** for that customer’s internal use is generally permitted. Operating one Ellmgate deployment **for many paying customers** as your product is not.
- **Embedding:** Using Ellmgate as a backend where **your company’s credentials** power the integration (not end-user IdP credentials harvested into your SaaS) may be Internal Business Purposes; embedding Ellmgate as the core of a commercial agent platform is not.

---

## Community and Enterprise product editions

| Edition        | Purpose                                                                                                                   |
| -------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **Community**  | Free activation on the official server; unlocks Community product features (including the console assistant).             |
| **Enterprise** | Operator-issued licence; unlocks Enterprise product features (SSO, SIEM export, advisor, advanced data protection, etc.). |

Product edition entitlements are enforced in software and may require periodic contact with the activation server. They are separate from your copyright licence to use the fair-code codebase.

---

## Contact

Commercial licensing, embed/OEM, white-label, and Enterprise questions:

- **Email:** contact@vindcom.com.au
- **Web:** https://ellmgate.ai/pricing

Fair-code reference: https://faircode.io

---

## Contributions

Contributions are welcome. By submitting a contribution you agree to the Ellmgate Contributor Licence Agreement in [`CLA.md`](https://github.com/VINDCOM-HQ/ellmgate/blob/main/CLA.md), which lets the Licensor distribute your contribution under this licence and under the Ellmgate Enterprise License.

---

## Attribution

VINDCOM wrote these terms for Ellmgate. They follow the fair-code approach described at faircode.io, which several other projects also use with their own licences.
