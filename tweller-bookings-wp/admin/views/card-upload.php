<?php
/** Upload from Card: the photos on a memory card, straight to a client's culling page. */
if ( ! defined( 'ABSPATH' ) ) exit;
$tf2_code = isset( $_GET['code'] ) ? sanitize_text_field( wp_unslash( $_GET['code'] ) ) : '';
?>
<div class="wrap tf2-wrap" id="tw-card" data-code="<?php echo esc_attr( $tf2_code ); ?>"
     data-new="<?php echo esc_url( admin_url( 'admin.php?page=tweller-flow-2-new' ) ); ?>"
     data-session="<?php echo esc_url( admin_url( 'admin.php?page=tweller-flow-2-sessions' ) ); ?>"
     data-login="<?php echo esc_url( wp_login_url() ); ?>"
     data-ajax="<?php echo esc_url( admin_url( 'admin-ajax.php' ) ); ?>">
    <div class="tf2-page-header"><h1>Upload from Card</h1></div>
    <div id="tw-notice" class="tw-notice" role="status" aria-live="polite" hidden></div>
    <div id="tw-sending"></div>
    <div id="tw-pick" class="tw-pick">
        <svg viewBox="0 0 48 48" width="52" height="52" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="M12 5h17l8 8v28a2 2 0 0 1-2 2H12a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/><path d="M17 11v6M22 11v6M27 11v6"/><path d="M24 36V25M19 29.5l5-5 5 5"/></svg>
        <h2 id="tw-pick-title">Put the memory card in the laptop</h2>
        <p id="tw-pick-text">Then choose the card, or a folder on this computer. JPGs are used where there are any. Shot in RAW only? The JPG your camera saved inside each RAW is used.</p>
        <button type="button" class="tf2-btn tf2-btn--primary tf2-btn--lg" id="tw-choose">Choose the card</button>
        <p class="tw-pick__small"><button type="button" class="tw-link" id="tw-choose-other">Card won't open? Try this way</button> or drag the folder with the photos here.</p>
        <input type="file" id="tw-folder" webkitdirectory multiple hidden>
    </div>
    <div id="tw-shoots"></div>
    <dialog id="tw-clients" class="tw-dialog" aria-label="Choose the client">
        <div class="tw-dialog__head"><input type="search" id="tw-search" placeholder="Search by name" autocomplete="off" aria-label="Search by name"><button type="button" class="tf2-btn tf2-btn--secondary" id="tw-clients-close">Close</button></div>
        <div id="tw-client-list" class="tw-dialog__list"></div>
    </dialog>
    <noscript>This page needs JavaScript.</noscript>
</div>
