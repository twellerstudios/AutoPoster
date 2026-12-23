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
$people = TwellerFlow2_Tree_Insights::people();
$all    = count( $people );
$total  = TwellerFlow2_Tree_Insights::totals( $people );
$days   = TwellerFlow2_Tree_Insights::days();
$items  = TwellerFlow2_Tree_Insights::items();
$gifts  = TwellerFlow2_Tree_Insights::gifts( 100 );
$photos = TwellerFlow2_Trees::photos_on();
$sum    = function ( $k ) use ( $days ) { return array_sum( array_column( $days, $k ) ); };
$when   = function ( $ts ) { return $ts ? wp_date( 'j M Y, g:i a', (int) $ts ) : ''; };
$chart  = function ( $title, $k ) use ( $days, $sum ) {
    $v   = array_column( $days, $k );
    $max = max( 1, max( $v ) );
    $h   = '<figure class="tg-chart"><figcaption><strong>' . esc_html( $title ) . '</strong> <span>' . number_format_i18n( $sum( $k ) ) . ' in the last 30 days</span></figcaption><div class="tg-plot" role="img" aria-label="' . esc_attr( $title . ' for each of the last 30 days. The table below has the numbers.' ) . '"><i class="tg-max">' . number_format_i18n( $max ) . '</i>';
    foreach ( $days as $d => $n ) {
        $tip = wp_date( 'j M', strtotime( $d . ' 12:00 UTC' ), new DateTimeZone( 'UTC' ) ) . ': ' . number_format_i18n( $n[ $k ] );
        $h  .= '<span class="tg-col" data-tip="' . esc_attr( $tip ) . '"><b style="height:' . round( 100 * $n[ $k ] / $max, 1 ) . '%"></b></span>';
    }
    $keys = array_keys( $days );
    $ax   = function ( $d ) { return esc_html( wp_date( 'j M', strtotime( $d . ' 12:00 UTC' ), new DateTimeZone( 'UTC' ) ) ); };
    return $h . '</div><div class="tg-axis"><span>' . $ax( $keys[0] ) . '</span><span>' . $ax( $keys[14] ) . '</span><span>' . $ax( end( $keys ) ) . '</span></div></figure>';
};
?>
<style>
.tg-tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:0 0 24px}
.tg-tiles div{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:16px 18px}
.tg-tiles strong{display:block;font-size:26px;line-height:1.1;color:#191919}
.tg-tiles span{color:#666;font-size:13px}
.tg-charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:20px}
.tg-chart{margin:0}.tg-chart figcaption{margin-bottom:10px;color:#666}.tg-chart figcaption strong{color:#191919}
.tg-plot{position:relative;display:flex;align-items:flex-end;height:120px;border-bottom:1px solid #d9d9d9;border-top:1px solid #eee}
.tg-max{position:absolute;top:2px;left:0;font:11px/1 sans-serif;color:#666;background:#fff;padding-right:4px}
.tg-col{position:relative;flex:1;height:100%;display:flex;align-items:flex-end;justify-content:center}
.tg-col b{display:block;width:calc(100% - 2px);max-width:24px;background:#257de0;border-radius:4px 4px 0 0}
.tg-col:hover b{background:#175fb0}
.tg-col:hover::after{content:attr(data-tip);position:absolute;bottom:calc(100% + 4px);left:50%;transform:translateX(-50%);background:#191919;color:#fff;font-size:12px;padding:4px 8px;border-radius:6px;white-space:nowrap;z-index:5}
.tg-axis{display:flex;justify-content:space-between;color:#666;font-size:12px;margin-top:4px}
.tg-bar{display:grid;grid-template-columns:110px 1fr;gap:10px;align-items:center;margin:0 0 7px}
.tg-bar i{display:flex;align-items:center;gap:8px;font-style:normal}.tg-bar i::before{content:"";height:14px;width:calc(var(--w)*.85);min-width:2px;background:#257de0;border-radius:0 4px 4px 0}
.tg-scroll{overflow-x:auto;max-height:560px;overflow-y:auto;border:1px solid #c3c4c7;margin-bottom:26px;background:#fff}
.tg-scroll table{border:0;min-width:860px}.tg-scroll thead th{position:sticky;top:0;background:#fff;box-shadow:0 1px 0 #c3c4c7;z-index:1}
.tg-num{text-align:right!important;font-variant-numeric:tabular-nums}
.tg-head{display:flex;flex-wrap:wrap;gap:10px 16px;align-items:center;margin:0 0 10px}.tg-head h2{margin:0;flex:1}
@media(max-width:700px){.tg-tiles{grid-template-columns:1fr 1fr}}
</style>
<div class="wrap tf2-wrap">
    <h1>Send a Gift</h1>
    <p class="tf2-description" style="max-width:720px;">
        <strong><?php echo esc_html( TwellerFlow2_Trees::BRAND ); ?>.</strong> Anyone can make a tree and share it. Friends wrap a virtual gift and leave it underneath.
        Notes and pictures are private to the person who gets the gift, so they are not shown here.
    </p>
    <?php if ( ! empty( $_GET['msg'] ) ) : ?><div class="tf2-alert tf2-alert--success">Saved.</div><?php endif; ?>

    <div class="tf2-card tf2-mb-6">
        <p style="margin-top:0;"><strong>Link to share:</strong> <a href="<?php echo esc_url( TwellerFlow2_Trees::url() ); ?>" target="_blank" rel="noopener"><?php echo esc_html( TwellerFlow2_Trees::url() ); ?></a>
            &nbsp; Button for any page: <code>[tweller_tree]</code></p>
        <p style="margin-bottom:0;"><strong>Pictures in gifts:</strong> <?php echo $photos ? 'On. They are kept in your storage bucket (' . esc_html( TwellerFlow2_Storage::providers()[ TwellerFlow2_Storage::settings()['provider'] ] ?? '' ) . ').' : 'Off, because photo storage is not switched on in this plugin. People can still type their own gift.'; ?></p>
    </div>

    <div class="tg-tiles">
        <?php foreach ( array(
            array( $total['people'], 'people' ), array( $total['trees'], 'trees made' ), array( $total['gifts'], 'gifts sent' ), array( $total['opened'], 'gifts opened' ),
            array( $total['by_hand'], 'wrapped by hand' ), array( $total['custom'], 'own ideas' ), array( $total['photos'], 'with a picture' ), array( $total['right_away'], 'open right away' ),
        ) as $x ) echo '<div><strong>' . esc_html( number_format_i18n( $x[0] ) ) . '</strong><span>' . esc_html( $x[1] ) . '</span></div>'; ?>
    </div>

    <div class="tf2-card tf2-mb-6">
        <div class="tg-charts"><?php echo $chart( 'Gifts sent', 'gifts' ) . $chart( 'Trees made', 'trees' ) . $chart( 'Visits', 'visits' ); // phpcs:ignore ?></div>
        <p class="tf2-description">Also in the last 30 days: <?php echo esc_html( number_format_i18n( $sum( 'started' ) ) ); ?> gifts were started, and share buttons were tapped <?php echo esc_html( number_format_i18n( $sum( 'shared' ) ) ); ?> times. Visits are counted from version 3.92.0 onward.</p>
        <details><summary>Show the daily numbers</summary>
            <table class="widefat striped" style="margin-top:10px;"><thead><tr><th>Day</th><th class="tg-num">Visits</th><th class="tg-num">Started wrapping</th><th class="tg-num">Gifts sent</th><th class="tg-num">Trees made</th><th class="tg-num">Shares</th></tr></thead><tbody>
            <?php foreach ( array_reverse( $days, true ) as $d => $n ) echo '<tr><td>' . esc_html( $d ) . '</td><td class="tg-num">' . (int) $n['visits'] . '</td><td class="tg-num">' . (int) $n['started'] . '</td><td class="tg-num">' . (int) $n['gifts'] . '</td><td class="tg-num">' . (int) $n['trees'] . '</td><td class="tg-num">' . (int) $n['shared'] . '</td></tr>'; ?>
            </tbody></table></details>
    </div>

    <?php if ( $items ) : ?>
    <div class="tf2-card tf2-mb-6"><h2 style="margin-top:0;">What people give</h2>
        <?php foreach ( $items as $x ) echo '<div class="tg-bar"><span>' . esc_html( $x['name'] ) . '</span><i style="--w:' . round( 100 * $x['n'] / $items[0]['n'], 1 ) . '%">' . (int) $x['n'] . '</i></div>'; ?>
    </div>
    <?php endif; ?>

    <div class="tg-head"><h2>People</h2>
        <input type="search" id="tg-find" placeholder="Find a name or email" aria-label="Find a name or email">
        <a class="button" href="<?php echo esc_url( wp_nonce_url( admin_url( 'admin-post.php?action=tweller_flow_2_trees_csv' ), 'tweller_flow_2_trees_csv' ) ); ?>">Download as a spreadsheet</a>
    </div>
    <div class="tg-scroll"><table class="widefat striped" id="tg-people">
        <thead><tr><th>Name</th><th>Email</th><th class="tg-num">Trees made</th><th class="tg-num">Gifts sent</th><th>Sent to</th><th class="tg-num">Gifts received</th><th class="tg-num">Opened</th><th>First seen</th><th>Last active</th></tr></thead><tbody>
        <?php if ( ! $people ) echo '<tr><td colspan="9">Nobody yet. Share the link above.</td></tr>'; ?>
        <?php foreach ( array_slice( $people, 0, 1000 ) as $p ) : $to = implode( ', ', array_slice( $p['to'], 0, 5 ) ) . ( count( $p['to'] ) > 5 ? ' and ' . ( count( $p['to'] ) - 5 ) . ' more' : '' ); ?>
            <tr><td><strong><?php echo esc_html( $p['name'] ); ?></strong></td><td><?php echo $p['email'] ? '<a href="mailto:' . esc_attr( $p['email'] ) . '">' . esc_html( $p['email'] ) . '</a>' : 'Not given'; ?></td>
                <td class="tg-num"><?php echo (int) $p['trees']; ?></td><td class="tg-num"><?php echo (int) $p['sent']; ?></td><td><?php echo esc_html( $to ); ?></td><td class="tg-num"><?php echo (int) $p['got']; ?></td><td class="tg-num"><?php echo (int) $p['opened']; ?></td>
                <td><?php echo esc_html( $when( $p['first'] ) ); ?></td><td><?php echo esc_html( $when( $p['last'] ) ); ?></td></tr>
        <?php endforeach; ?></tbody></table></div>
    <?php if ( $all > 1000 ) echo '<p>Showing the latest 1,000 of ' . esc_html( number_format_i18n( $all ) ) . '. The spreadsheet has everyone.</p>'; ?>
    <script>document.getElementById('tg-find').addEventListener('input',function(){var q=this.value.trim().toLowerCase();document.querySelectorAll('#tg-people tbody tr').forEach(function(r){r.hidden=q!==''&&r.textContent.toLowerCase().indexOf(q)<0;});});</script>

    <h2>Newest gifts</h2>
    <div class="tg-scroll"><table class="widefat striped">
        <thead><tr><th>From</th><th>To</th><th>Sent</th><th>Can be opened</th><th>Opened</th><th>Emails</th></tr></thead><tbody>
        <?php if ( ! $gifts ) echo '<tr><td colspan="6">No gifts yet.</td></tr>'; ?>
        <?php foreach ( $gifts as $x ) : $mail = array_filter( array( $x->told_at ? 'recipient' : '', $x->thanked_at ? 'sender' : '' ) ); ?>
            <tr><td><?php echo esc_html( $x->from_name ); ?></td><td><a href="<?php echo esc_url( TwellerFlow2_Trees::url( $x->slug ) ); ?>" target="_blank" rel="noopener"><?php echo esc_html( $x->tree_name ); ?></a></td><td><?php echo esc_html( $when( $x->created_at ) ); ?></td>
                <td><?php echo (int) $x->opens > (int) $x->created_at ? '6am, December 25th' : 'Right away'; ?></td><td><?php echo $x->opened_at ? esc_html( $when( $x->opened_at ) ) : 'Not yet'; ?></td><td><?php echo $mail ? esc_html( 'Sent to ' . implode( ' and ', $mail ) ) : 'None sent'; ?></td></tr>
        <?php endforeach; ?></tbody></table></div>

    <div class="tf2-card tf2-mb-6">
        <h2 style="margin-top:0;">Settings</h2>
        <form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
            <input type="hidden" name="action" value="tweller_flow_2_trees_save">
            <?php wp_nonce_field( 'tweller_flow_2_trees_save' ); ?>
            <table class="form-table" role="presentation">
                <tr><th>Trees</th><td><label><input type="checkbox" name="enabled" value="1" <?php checked( $s['enabled'] ); ?>> Open to the public</label></td></tr>
                <tr><th>Emails</th><td><label><input type="checkbox" name="emails" value="1" <?php checked( $s['emails'] ); ?>> Email people their private link, and email both people when a gift is sent</label><br>
                    <label><input type="checkbox" name="need_email" value="1" <?php checked( $s['need_email'] ); ?>> Require an email address, so both people always get one</label>
                    <p class="tf2-description">The person gets "You got a gift from…" and the sender gets "You sent a gift to…". After 10 gifts in six hours, the rest are gathered into one email. The studio is not copied.</p></td></tr>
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
