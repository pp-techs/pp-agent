---
"@workspace/desktop": patch
---

The agent and its research helpers can now read pages built by scripts, such as web apps that used to come back empty. When a page looks empty or shows a bot check, PP Agent loads it again in a hidden browser of its own, without your sign-ins, and reads what the page shows; this needs the PP Agent window to be open. A research plan now also warns you when helpers cannot use the web, and says how to allow it.
