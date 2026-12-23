<?php if ( ! defined( 'ABSPATH' ) ) exit;
/** @var array $s  settings */
/** @var object $stats */
/** @var array $rows  newest 100 trees, reported ones first */
$btn = function ( $id, $do, $label, $confirm = '' ) {
    return '<form method="post" action="' . esc_url( admin_url( 'admin-post.php' ) ) . '" style="display:inline"' . ( $confirm ? ' onsubmit="return confirm(\'' . esc_js( $confirm ) . '\')"' : '' ) . '>'
        . '<input type="hidden" name="action" value="tweller_flow_2_trees_act"><input type="hidden" name="tree" value="' . (int) $id . '"><input type="hidden" name="do" value="' . esc_attr( $do ) . '">'
        . wp_nonce_field( 'tweller_flow_2_trees_' . (int) $id, '_wpnonce', true, false )
        . '<button class="button button-small">' . esc_html( $label ) . '</button></form> ';
};
?>
<div class="wrap tf2-wrap">
    <h1>Christmas Trees</h1>
    <p class="tf2-description" style="max-width:720px;">
        Anyone can make a tree and share it. Friends wrap a virtual gift and leave it underneath. Free, and no account needed.
        Messages are private to the person who owns the tree, so they are not shown here.
    </p>
    <?php if ( ! empty( $_GET['msg'] ) ) : ?><div class="tf2-alert tf2-alert--success">Saved.</div><?php endif; ?>

    <div class="tf2-card tf2-mb-6">
        <p style="margin-top:0;"><strong>Link to share:</strong> <a href="<?php echo esc_url( TwellerFlow2_Trees::url() ); ?>" target="_blank" rel="noopener"><?php echo esc_html( TwellerFlow2_Trees::url() ); ?></a>
            &nbsp; Button for any page: <code>[tweller_tree]</code></p>
        <p style="margin-bottom:0;"><strong><?php echo number_format_i18n( $stats->trees ); ?></strong> trees, <strong><?php echo number_format_i18n( $stats->with_gifts ); ?></strong> with gifts,
            <strong><?php echo number_format_i18n( $stats->gifts ); ?></strong> gifts wrapped, <strong><?php echo number_format_i18n( $stats->opened ); ?></strong> opened</p>
    </div>

    <div class="tf2-card tf2-mb-6">
        <h2 style="margin-top:0;">Settings</h2>
        <form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
            <input type="hidden" name="action" value="tweller_flow_2_trees_save">
            <?php wp_nonce_field( 'tweller_flow_2_trees_save' ); ?>
            <table class="form-table" role="presentation">
                <tr><th>Trees</th><td><label><input type="checkbox" name="enabled" value="1" <?php checked( $s['enabled'] ); ?>> Open to the public</label></td></tr>
                <tr><th>Emails</th><td><label><input type="checkbox" name="emails" value="1" <?php checked( $s['emails'] ); ?>> Email people their private link and tell them when gifts arrive</label>
                    <p class="tf2-description">Only people who typed an address. At most one gift email every six hours each. The studio is not copied.</p></td></tr>
                <tr><th><label for="tr-cta">Studio link</label></th><td><input type="text" id="tr-cta" name="cta_text" class="regular-text" value="<?php echo esc_attr( $s['cta_text'] ); ?>">
                    <p class="tf2-description">A small link in the menu on every tree. Leave empty to hide it.</p></td></tr>
                <tr><th><label for="tr-url">Goes to</label></th><td><input type="url" id="tr-url" name="cta_url" class="regular-text" value="<?php echo esc_attr( $s['cta_url'] ); ?>" placeholder="Your booking page"></td></tr>
            </table>
            <p><button class="button button-primary">Save</button></p>
        </form>
    </div>

    <h2>Newest trees</h2>
    <table class="widefat striped">
        <thead><tr><th>Tree</th><th>Gifts</th><th>Made</th><th>Reports</th><th>Status</th><th></th></tr></thead>
        <tbody>
        <?php if ( ! $rows ) : ?><tr><td colspan="6">No trees yet. Share the link above to get the first one up.</td></tr><?php endif; ?>
        <?php foreach ( $rows as $r ) : ?>
            <tr>
                <td><a href="<?php echo esc_url( TwellerFlow2_Trees::url( $r->slug ) ); ?>" target="_blank" rel="noopener"><?php echo esc_html( $r->name ); ?></a><?php if ( $r->greeting ) echo '<br><small>' . esc_html( $r->greeting ) . '</small>'; ?></td>
                <td><?php echo (int) $r->gifts; ?></td>
                <td><?php echo esc_html( wp_date( 'j M Y, g:i a', (int) $r->created_at ) ); ?></td>
                <td><?php echo $r->reports ? '<strong style="color:#a01d26">' . (int) $r->reports . '</strong>' : '0'; ?></td>
                <td><?php echo $r->status === 'live' ? 'Live' : 'Hidden'; ?></td>
                <td><?php
                    echo $r->status === 'live' ? $btn( $r->id, 'hide', 'Hide' ) : $btn( $r->id, 'show', 'Show again' ); // phpcs:ignore
                    if ( $r->reports && $r->status === 'live' ) echo $btn( $r->id, 'clear', 'Clear reports' ); // phpcs:ignore
                    echo $btn( $r->id, 'erase', 'Delete', 'Delete this tree and all its gifts for good?' ); // phpcs:ignore
                ?></td>
            </tr>
        <?php endforeach; ?>
        </tbody>
    </table>
</div>
