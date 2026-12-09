# Secret Santa Architecture & Privacy Model

This document details the matching algorithm, cryptographic sealing, anonymity boundaries, and email/reveal delivery flows in `src/secret-santa/` and `docs/secret-santa.mjs`.

## 1. End-to-End Draw & Distribution Flow

```mermaid
flowchart TD
    CFG["Event Config<br/>(participants, budgets, wishlists, constraints, mode)"] --> VAL["validateEventConfig()"]
    VAL --> BUD["analyzeBudgetAndWishlists()<br/>(median/p75 suggestion & readiness flags)"]
    VAL --> MATCH["solveSecretSanta()<br/>(CSPRNG + MCV Backtracking)"]

    MATCH --> TOK["createRevealToken()<br/>(AES-256-GCM + optional PIN)"]
    MATCH --> LEDGER["sealLedger()<br/>(per-giver sealedEntries + optional adminManifest)"]
    MATCH --> EMAIL["renderAssignmentEmail()<br/>(HTML, plain text, .eml, mailto:)"]

    TOK --> EMAIL

    EMAIL --> STATIC["GitHub Pages (Static)<br/>Copy #reveal= link / mailto: / .eml download"]
    EMAIL --> LOCAL["CLI / Local Docker Container<br/>Live SMTP (nodemailer) or Resend API"]
    LEDGER --> LOCAL_DISK[("Encrypted secret-santa.ledger.json<br/>(Local disk / Docker volume)")]
```

---

## 2. Anonymity Model: Blind Mode vs. Trusted Admin ("Head Elf") Mode

### Blind Mode (`mode: "blind"`)
Even the organizer running the draw never sees who drew whom. Each giver's assignment is individually encrypted in `sealedEntries[]`, and `adminManifest` is explicitly `null`.

```mermaid
sequenceDiagram
    participant Org as Organizer (also playing)
    participant CLI as santas-helper CLI / Browser
    participant Ledger as secret-santa.ledger.json
    participant Alice as Participant (Alice)

    Org->>CLI: draw --mode blind --send
    CLI->>CLI: Solve constraints in memory
    CLI->>Ledger: Write per-giver AES-256-GCM sealedEntries (adminManifest = null)
    CLI->>Alice: Send assignment email / #reveal= link
    CLI-->>Org: "Sent to Alice" (NEVER prints receiver name)

    Note over Org,Alice: Later, Alice loses her email...
    Org->>CLI: resend ledger.json --to alice@example.com --passphrase ***
    CLI->>Ledger: Decrypt ONLY Alice's sealedEntry in memory
    CLI->>Alice: Re-send assignment email
    CLI-->>Org: "Re-sent to Alice" (still blind!)
```

### Trusted Admin ("Head Elf") Mode (`mode: "admin"`)
A trusted coordinator can unlock `adminManifest` with the ledger passphrase to inspect assignments, update wishlist details, and relay anonymous Q&A without exposing the Giver to the Receiver.

```mermaid
sequenceDiagram
    participant Giver as Secret Santa (Giver)
    participant Admin as Trusted Admin ("Head Elf")
    participant Tool as santas-helper admin / Web UI
    participant Recv as Recipient (Receiver)

    Giver->>Admin: "Can you ask what sweater size they wear?"
    Admin->>Tool: Relay Question (--from Giver, --message "...")
    Tool->>Tool: Look up Giver -> Receiver in adminManifest<br/>Strip Giver name & email completely
    Tool->>Recv: Send Anonymous Question email (Reply-To: Admin)

    Recv->>Admin: "I wear Medium, and I love forest green!"
    Admin->>Tool: Relay Answer (--from Receiver, --message "...")
    Tool->>Tool: Look up Receiver -> Giver in adminManifest
    Tool->>Giver: Forward Receiver's reply (identity preserved)
```

---

## 3. Web Crypto Envelope & `#reveal=` Links

Both Node.js 20+ and modern browsers implement `globalThis.crypto.subtle`, allowing identical cryptographic code in `src/secret-santa/crypto.mjs` and `docs/lib/secret-santa/crypto.mjs`.

```mermaid
flowchart LR
    PASS["Passphrase or Optional PIN"] --> PBKDF2["PBKDF2-SHA256<br/>(100,000 iterations + 16-byte random salt)"]
    PBKDF2 --> KEY["256-bit AES-GCM Key"]
    PLAIN["JSON Payload<br/>(event, budget, receiver, wishlist)"] --> AES["AES-256-GCM Encrypt<br/>(12-byte random IV)"]
    KEY --> AES
    AES --> ENV["Envelope JSON<br/>{ v:1, alg, salt, iv, ct, p: 0|1 }"]
    ENV --> B64["Base64URL Encode"]
    B64 --> URL["https://.../secret-santa.html#reveal=TOKEN"]
```

- Because the `#reveal=...` payload lives in the **URL fragment (`#`)**, browsers never transmit it in HTTP requests to GitHub Pages.
- When `p: 1` (PIN-protected), the reveal page prompts the participant for their personal access code before deriving the AES key.

---

## 4. Constraint-Satisfaction Matcher (`matcher.mjs`)

```mermaid
flowchart TD
    START["Participants N >= 3"] --> GRAPH["buildConstraintGraph()<br/>1. Self-exclusion<br/>2. Household auto-exclusions<br/>3. Mutual & directed exclusions<br/>4. Prior-year exclusions<br/>5. Forced pairs"]
    GRAPH --> DOMAIN["Build shuffled allowed receiver list per giver<br/>(using crypto.getRandomValues)"]
    DOMAIN --> MCV["Backtrack: Pick unassigned giver<br/>with FEWEST legal moves (MCV)"]
    MCV --> TRY["Try next unused receiver<br/>(checking noReciprocalPairs if enabled)"]
    TRY -->|Valid & more givers| MCV
    TRY -->|Dead end| BACK["Backtrack to previous choice"]
    TRY -->|All assigned| OK["Return valid derangement"]
    BACK -->|Exhausted / > maxSteps| FAIL["Return error + household/exclusion diagnostics"]
```
