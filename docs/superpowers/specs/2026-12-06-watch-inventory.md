# Watch Inventory

The owner catalogs watches manually in a private collection. The gallery is the default view, with a sortable table for inventory work. Search covers manufacturer, model, reference, and serial number. Filters cover manufacturer, movement, dial color, case material, and lug width. Bezel is a reference for photo-led browsing and organized specifications. Watch Inventory has its own visual design and uses photos supplied by the owner and editors.

Each watch has a manufacturer and model, with optional reference, serial number, purchase date, price and currency, dial color, case material, movement type and caliber, and lug width in millimeters. Each watch supports multiple original photos, a cover choice, and a chronological journal with author and date.

The private collection uses individual email and password logins. The owner can invite, change, and revoke viewer and editor access. Viewers can read the collection and journals. Editors can also add and edit watches, manage photos, and write journal entries. Only the owner can permanently delete watches and export inventory, journal entries, and original photos. Membership follows the user identity so a later social sign-in can be linked.

The owner writes, previews, and publishes public blog posts and explicitly chooses the images to publish. Any watch association stays private. Each published post can enable a collapsible WidgetBot discussion that defaults to the configured Discord channel and supports a per-post override. The public blog is readable without signing in. Discord handles discussion and moderation.

Next.js renders pages and handles requests on Vercel. HTMX updates page sections. Supabase supplies email authentication, the database, and photo storage. GitHub Actions in tbbates/watch-inventory check pull requests and deploy the app and schema changes from main. The local .envrc is excluded from Git.
