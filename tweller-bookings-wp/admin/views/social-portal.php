<?php if ( ! defined( 'ABSPATH' ) ) exit;
/** @var array $people @var array $albums @var array $log @var array|false $fresh */
$btn = function ( $do, $id, $label, $class = 'button', $confirm = '' ) {
    echo '<form method="post" action="' . esc_url( admin_url( 'admin-post.php' ) ) . '" style="display:inline-block;margin:0 4px 4px 0"' . ( $confirm ? ' onsubmit="return confirm(' . esc_attr( wp_json_encode( $confirm ) ) . ')"' : '' ) . '>';
    wp_nonce_field( 'tweller_social_portal', '_wpnonce', false );
    echo '<input type="hidden" name="action" value="tweller_social_portal"><input type="hidden" name="id" value="' . (int) $id . '"><button class="' . esc_attr( $class ) . '" name="do" value="' . esc_attr( $do ) . '">' . esc_html( $label ) . '</button></form>';
};
$not_asked = array_filter( $albums, function ( $a ) { return ! $a['info']['recorded'] && ! $a['shown']; } );
$portal = TwellerFlow2_Social_Portal::url();
?>
<div class="wrap">
    <h1>Social Media Portal</h1>
    <?php if ( ! empty( $_GET['err'] ) ) : ?><div class="notice notice-error"><p><?php echo esc_html( wp_unslash( $_GET['err'] ) ); ?></p></div>
    <?php elseif ( ! empty( $_GET['saved'] ) && ! $fresh ) : ?><div class="notice notice-success is-dismissible"><p>Saved.</p></div><?php endif; ?>
    <?php if ( $fresh ) : ?>
        <div class="notice notice-success"><p><strong><?php echo esc_html( $fresh['name'] ); ?>’s link is ready.</strong> <?php echo $fresh['emailed'] ? 'It has been emailed to them. You can also send it yourself:' : 'The email could not be sent, so send them this link yourself:'; ?></p>
        <p><input type="text" class="large-text code" readonly onclick="this.select()" aria-label="Set-password link" value="<?php echo esc_attr( $fresh['link'] ); ?>"></p>
        <p>They choose their own password with it. It works once, for <?php echo (int) TwellerFlow2_Social_Portal::LINK_DAYS; ?> days.</p></div>
    <?php endif; ?>
    <p>Your social media person signs in at <a href="<?php echo esc_url( $portal ); ?>" target="_blank" rel="noopener"><?php echo esc_html( $portal ); ?></a>. They see only the albums switched on below, by the client’s first name, and can download up to the number of photos each client allows.</p>

    <h2>People</h2>
    <?php if ( $people ) : ?>
    <table class="widefat striped"><thead><tr><th>Name</th><th>Email</th><th>Last visit</th><th></th></tr></thead><tbody>
        <?php foreach ( $people as $p ) : ?>
        <tr><td><strong><?php echo esc_html( $p['name'] ); ?></strong></td><td><?php echo esc_html( $p['email'] ); ?></td>
            <td><?php echo esc_html( $p['seen'] ? mysql2date( 'j M Y, g:i a', $p['seen'] ) : ( $p['joined'] ? 'Joined' : 'Has not signed in yet' ) ); ?></td>
            <td><?php $btn( 'invite', $p['id'], $p['joined'] ? 'New password link' : 'Send link again' ); $btn( 'remove', $p['id'], 'Remove', 'button', 'Remove ' . $p['name'] . ' from the portal? They are signed out straight away.' ); ?></td></tr>
        <?php endforeach; ?>
    </tbody></table>
    <?php endif; ?>
    <form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>" style="margin:14px 0 28px">
        <?php wp_nonce_field( 'tweller_social_portal' ); ?><input type="hidden" name="action" value="tweller_social_portal">
        <label>Name <input type="text" name="name" required></label> <label>Email <input type="email" name="email" required class="regular-text"></label>
        <button class="button button-primary" name="do" value="add">Add and send their link</button>
    </form>

    <h2>Albums</h2>
    <p>Delivered albums that are OK to post show automatically. Clients who asked for privacy never appear here.</p>
    <?php if ( $not_asked ) : ?>
        <div class="notice notice-warning inline"><p><strong><?php echo count( $not_asked ); ?> older album<?php echo count( $not_asked ) === 1 ? ' is' : 's are'; ?> hidden</strong> because the client was booked before the posting question existed. Switch on the ones you know are fine.</p>
        <p><?php $btn( 'show_not_asked', 0, 'Show all of them', 'button', 'Show every older album, including clients who were never asked?' ); ?></p></div><br>
    <?php endif; ?>
    <?php if ( ! $albums ) : ?><p>No delivered albums yet.</p><?php else : ?>
    <table class="widefat striped"><thead><tr><th>Client</th><th>Shoot</th><th>Photos</th><th>Posting</th><th>On the portal</th></tr></thead><tbody>
        <?php foreach ( $albums as $a ) : $s = $a['session']; ?>
        <tr><td><a href="<?php echo esc_url( admin_url( 'admin.php?page=tweller-flow-2-session&id=' . $s->id ) ); ?>"><?php echo esc_html( $s->client_name ); ?></a></td>
            <td><?php echo esc_html( implode( ' · ', array_filter( array( TwellerFlow2_Photo_Automation::shoot_info( $s )['type'], $s->session_date ? mysql2date( 'j M Y', $s->session_date ) : '' ) ) ) ); ?></td>
            <td><?php echo (int) $s->photo_count; ?></td>
            <td><?php echo esc_html( ( $a['info']['recorded'] ? '' : 'Never asked. ' ) . ( $a['info']['limit'] === null ? 'As many as you like' : $a['info']['remaining'] . ' of ' . $a['info']['limit'] . ' left' ) ); ?></td>
            <td><strong><?php echo $a['shown'] ? 'Shown' : 'Hidden'; ?></strong> &nbsp;<?php $btn( $a['shown'] ? 'hide' : 'show', $s->id, $a['shown'] ? 'Hide' : 'Show', 'button button-small' ); ?></td></tr>
        <?php endforeach; ?>
    </tbody></table>
    <?php endif; ?>

    <h2>Downloads</h2>
    <?php if ( ! $log ) : ?><p>Nothing downloaded yet.</p><?php else : ?>
    <table class="widefat striped"><thead><tr><th>When</th><th>Who</th><th>Album</th><th>New photos</th></tr></thead><tbody>
        <?php foreach ( $log as $l ) : ?><tr><td><?php echo esc_html( mysql2date( 'j M Y, g:i a', $l['at'] ) ); ?></td><td><?php echo esc_html( $l['who'] ); ?></td><td><?php echo esc_html( $l['client_name'] ); ?></td><td><?php echo (int) $l['count']; ?></td></tr><?php endforeach; ?>
    </tbody></table>
    <?php endif; ?>
</div>
