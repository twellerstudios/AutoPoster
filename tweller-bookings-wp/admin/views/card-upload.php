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
        <h2 id="tw-pick-title">Put the memory card in</h2>
        <p id="tw-pick-text">Then choose the card, or a folder. JPGs are used where there are any. Shot in RAW only? The JPG your camera saved inside each RAW is used.</p>
        <div id="tw-look" class="tw-look" hidden>
            <div class="tw-look__row"><strong id="tw-look-what" role="status"></strong><span id="tw-look-n"></span></div>
            <div class="tw-bar" id="tw-look-bar"><i></i></div>
            <p id="tw-look-left"></p>
            <div id="tw-look-pics" class="tw-look__pics" aria-hidden="true"></div>
        </div>
        <button type="button" class="tf2-btn tf2-btn--primary tf2-btn--lg" id="tw-choose">Choose the card</button>
        <p class="tw-pick__small"><button type="button" class="tw-link" id="tw-choose-other">Card won't open? Try this way</button> or drag the folder with the photos here.</p>
        <input type="file" id="tw-folder" webkitdirectory multiple hidden>
    </div>
    <div id="tw-shoots"></div>
    <dialog id="tw-clients" class="tw-dialog" aria-label="Choose the client">
        <div class="tw-dialog__head"><input type="search" id="tw-search" placeholder="Search by name" autocomplete="off" aria-label="Search by name"><button type="button" class="tf2-btn tf2-btn--secondary" id="tw-clients-close">Close</button></div>
        <div id="tw-client-list" class="tw-dialog__list"></div>
    </dialog>
    <dialog id="tw-inc" class="tw-dialog tw-dialog--small" aria-labelledby="tw-inc-title">
        <form method="dialog" id="tw-inc-form">
            <h2 id="tw-inc-title"></h2>
            <p id="tw-inc-text" class="tw-muted"></p>
            <div class="tw-count"><button type="button" data-add="-1" aria-label="One less">−</button><input type="number" id="tw-inc-n" min="1" max="998" inputmode="numeric" aria-labelledby="tw-inc-title"><button type="button" data-add="1" aria-label="One more">+</button><button type="button" data-add="5">+5</button><button type="button" data-add="10">+10</button></div>
            <p id="tw-inc-bad" class="tw-bad" role="alert" hidden></p>
            <div class="tw-go"><button type="submit" class="tf2-btn tf2-btn--primary tf2-btn--lg" id="tw-inc-save">Save</button><button type="button" class="tf2-btn tf2-btn--secondary tf2-btn--lg" id="tw-inc-close">Cancel</button></div>
        </form>
    </dialog>
    <noscript>This page needs JavaScript.</noscript>
</div>
