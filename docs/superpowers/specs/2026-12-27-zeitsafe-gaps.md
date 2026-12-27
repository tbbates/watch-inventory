# ZeitSafe gaps worth closing

Dec 27, 2026 · @Brad Bates

A ranked list of what ZeitSafe is missing, from the public site at zeitsafe.com and the watch-inventory repo as of the Dec 26 commit (Markdown for journal and blog). I read the code and HANDOFF.md only. Nothing in the repo or on the live site was changed.

Effort is rough: **small** is an evening, **medium** is a weekend, **large** is more than that.

## Fix first: protect what’s already there

1. **The public repo shows your infrastructure.** HANDOFF.md names your sign-in email, your account’s user ID, the Supabase project ref, the Vercel team and project IDs and the DNS setup, and logs1.txt is a Postgres log. None of it is a secret key, but it hands anyone a map. Move HANDOFF.md somewhere private and delete logs1.txt. Note that utterances needs a public repo for blog comments, so if you make this repo private, point utterances at a separate empty public repo. *Small.*
2. **The backup ZIP is incomplete, and there’s no way back in.** The owner export packs categories, fields, items, values, item photos and the journal, but leaves out attachments (files, links, journal images and covers), blog posts and their photos, category icons and sharing. There’s no import, so the ZIP can’t rebuild the collection. Also check whether daily backups are on in Supabase; I couldn’t see that. *Small for the export, medium for a restore.*
3. **Recent fixes haven’t been tried on the live site.** HANDOFF.md lists the item photo upload fix, attachments, journal images, journal edit, the column picker and the Excel export as committed but not clicked through on prod as owner, editor and viewer. The photo bug was a real one, so it’s worth ten minutes to confirm it’s gone. *Small.*
4. **No two-factor sign-in.** The vault holds serial numbers, prices and photos of valuables, and sign-in is email and an 8-character password. Supabase supports authenticator-app codes. The sign-up endpoint is also open to anyone, who gets an empty account; that’s harmless today but worth closing to invite-only. *Small to medium.*

## Features collectors expect

5. **Insurance report.** One click for a PDF of each item, or the whole collection: photo, maker, reference, serial, purchase date and price, current value, and receipts. This is what an insurer or a claim actually asks for, and you already hold almost all of it. *Medium.*
6. **Current value and collection totals.** Items carry purchase price only. Add current value with an “as of” date and a source (appraisal, market check), keep the history, and show totals per category and overall with gain or loss. Today the list shows only an item count. *Medium.*
7. **Service history with reminders.** The journal is free text. A structured service record (date, who did it, cost, what was done, accuracy after) plus a “next service due” date would let ZeitSafe email you when a watch is due. Your Proton email sending is already set up. Warranty end dates fit the same pattern. *Medium.*
8. **Status, provenance and box and papers.** Mark an item owned, in service, loaned, sold, gifted or on the wishlist, and hide sold items from the main grid. Add who it came from and who it went to, and a checklist for box, papers, extra links and service cards, which matters a lot at resale. Custom select fields cover part of this today; hiding and the ownership chain need code. *Small to medium.*
9. **Wear and accuracy tracking.** A quick “wore it today” button and a seconds-per-day log give you wear counts, a rotation view and early warning that a watch needs service. *Medium.*

## Product basics

10. **Phone use.** There’s no web app manifest, so it can’t be added to the home screen as an app, and photo inputs open the file picker instead of the camera. I found no resizing of uploads, so full-size phone photos are likely loading in the grid. *Small to medium.*
11. **Tests that guard the data.** The database permission tests have never run, and CI doesn’t run them, while every push to main runs migrations on production. Running those tests in CI, and adding the attachments cases, protects shared viewers from seeing the wrong category. CI also still sets unused Discord variables. *Medium.*
12. **The public face.** The home page is only a sign-in form, the blog has no posts yet, there’s no privacy page (worth having once you invite other people), and www.zeitsafe.com isn’t set up. *Small.*

## Already covered elsewhere

- **Claude access:** a ZeitSafe MCP server for adding journal entries from Plaud recordings is being sketched separately.

## What I couldn’t see

- The signed-in site itself, so the features above come from the code, not from clicking through.
- Supabase backup settings and whether the Dec 14 to Dec 25 migrations applied on production.
