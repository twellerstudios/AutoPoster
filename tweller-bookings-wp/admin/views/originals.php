<?php if ( ! defined( 'ABSPATH' ) ) exit; ?>
<div class="wrap">
    <h1>White Background Sets</h1>
    <?php if ( ! empty( $_GET['saved'] ) ) : ?><div class="notice notice-success is-dismissible"><p>Saved.</p></div><?php endif; ?>
    <?php if ( ! empty( $_GET['err'] ) ) : ?><div class="notice notice-error"><p><?php echo esc_html( wp_unslash( $_GET['err'] ) ); ?></p></div><?php endif; ?>
    <p>Upload a shoot's previews from Lightroom or the app and the client can buy them from inside their album. Bought photos are pulled into Lightroom with <strong>Library &gt; Plug-in Extras &gt; Get Purchased Originals</strong>.</p>

    <h2>Prices (TT$)</h2>
    <form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
        <?php wp_nonce_field( 'tweller_originals_save' ); ?>
        <input type="hidden" name="action" value="tweller_originals_save">
        <table class="form-table" role="presentation">
            <tr><th scope="row">On sale</th><td><label><input type="checkbox" name="enabled" value="1" <?php checked( $s['enabled'] ); ?>> Show white background sets in client albums</label></td></tr>
            <tr><th scope="row"><label for="o-each">One photo</label></th><td><input id="o-each" type="number" step="0.01" min="1" name="each" value="<?php echo esc_attr( $s['each'] ); ?>" class="small-text"></td></tr>
            <tr><th scope="row">Set</th><td><input aria-label="Photos in a set" type="number" min="2" name="set_size" value="<?php echo esc_attr( $s['set_size'] ); ?>" class="small-text"> photos for <input aria-label="Set price" type="number" step="0.01" min="1" name="set_price" value="<?php echo esc_attr( $s['set_price'] ); ?>" class="small-text"></td></tr>
            <tr><th scope="row"><label for="o-all">All photos</label></th><td><input id="o-all" type="number" step="0.01" min="1" name="all" value="<?php echo esc_attr( $s['all'] ); ?>" class="small-text"><p class="description">Also the most anyone pays: once their choices reach this price, they get every photo.</p></td></tr>
        </table>
        <?php submit_button( 'Save prices' ); ?>
    </form>

    <h2>Orders</h2>
    <?php if ( ! $orders ) : ?><p>No orders yet.</p><?php else : ?>
    <table class="widefat striped">
        <thead><tr><th>Date</th><th>Client</th><th>Photos</th><th>Amount</th><th>Status</th><th></th></tr></thead>
        <tbody>
        <?php foreach ( $orders as $o ) :
            $sess = TwellerFlow2_Session::get( $o->session_id );
            $n    = count( (array) json_decode( (string) $o->photo_ids, true ) );
            $label = array( 'pending' => 'Not paid yet', 'verifying' => 'Receipt to check', 'paid' => $o->fulfilled_at ? 'Paid, in the album' : 'Paid, to edit' )[ $o->status ]; ?>
            <tr>
                <td><?php echo esc_html( mysql2date( 'j M Y, g:i a', $o->created_at ) ); ?></td>
                <td><?php if ( $sess ) : ?><a href="<?php echo esc_url( admin_url( 'admin.php?page=tweller-flow-2-session&id=' . $sess->id ) ); ?>"><?php echo esc_html( $sess->client_name ); ?></a><?php endif; ?></td>
                <td><?php echo esc_html( $o->is_all ? "Full set ($n)" : $n ); ?></td>
                <td>TT$<?php echo esc_html( number_format( (float) $o->amount, 2 ) ); ?></td>
                <td><?php echo esc_html( $label ); ?><?php if ( $o->receipt_url ) : ?> · <a href="<?php echo esc_url( $o->receipt_url ); ?>" target="_blank" rel="noopener">Receipt</a><?php endif; ?></td>
                <td><?php if ( $o->status !== 'paid' ) : ?>
                    <form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
                        <?php wp_nonce_field( 'tweller_originals_order' ); ?>
                        <input type="hidden" name="action" value="tweller_originals_order"><input type="hidden" name="ref" value="<?php echo esc_attr( $o->order_ref ); ?>">
                        <button class="button button-primary" name="do" value="paid">Mark paid</button>
                        <button class="button" name="do" value="reject">Turn down</button>
                    </form>
                <?php endif; ?></td>
            </tr>
        <?php endforeach; ?>
        </tbody>
    </table>
    <?php endif; ?>
</div>
