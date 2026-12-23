# It's the Thought That Counts: the 3D page source

The public Christmas tree page (`/send-a-gift/`) in the Tweller Bookings WP plugin.
This folder is the source; the plugin ships only the built file.

    npm install
    npm run build    # writes ../tweller-bookings-wp/public/js/tree.js

- `src/main.js` screens and flow, `src/world.js` scene and camera, `src/gift.js` box, paper and ribbon,
  `src/tree.js` the tree, `src/items.js` what goes in the box, `src/patterns.js` paper prints.
- Choices the page and the server must agree on live in `tweller-bookings-wp/public/js/tree-choices.json`.
- Server side: `tweller-bookings-wp/includes/class-trees.php`. Test: `WP_LOAD=/path/to/wp-load.php php tests/trees-test.php`.
