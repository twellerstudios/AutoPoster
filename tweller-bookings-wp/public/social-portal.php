<?php if ( ! defined( 'ABSPATH' ) ) exit;
/** The social media portal's pages. @var string $screen login|forgot|password|albums|album */
$css   = TWELLER_FLOW_2_PLUGIN_URL . 'public/css/social-portal.css?v=' . TWELLER_FLOW_2_VERSION;
$js    = TWELLER_FLOW_2_PLUGIN_URL . 'public/js/social-portal.js?v=' . TWELLER_FLOW_2_VERSION;
$nonce = wp_create_nonce( 'tweller_social_portal' );
$form  = '<form method="post" action="' . esc_url( self::url() ) . '"><input type="hidden" name="_wpnonce" value="' . esc_attr( $nonce ) . '">';
$inside = in_array( $screen, array( 'albums', 'album' ), true );
$left  = function ( $info ) { return $info['limit'] === null ? 'No limit' : ( $info['remaining'] === 0 ? 'All ' . $info['limit'] . ' used' : $info['remaining'] . ' left to post' ); };
?><!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow"><title>Social media portal | Tweller Studios</title>
<link rel="stylesheet" href="<?php echo esc_url( $css ); ?>">
</head>
<body class="sp-<?php echo esc_attr( $screen ); ?>">
<header class="top">
    <a class="brand" href="<?php echo esc_url( self::url() ); ?>"><img src="<?php echo esc_url( TWELLER_FLOW_2_PLUGIN_URL . 'public/img/mark-white.png' ); ?>" alt=""><span>Tweller Studios <small>Social media portal</small></span></a>
    <?php if ( $inside ) echo $form; ?><?php if ( $inside ) : ?><button class="out" name="do" value="logout">Sign out</button></form><?php endif; ?>
</header>
<main>
<?php if ( ! $inside ) : ?>
    <div class="box">
        <?php if ( $error ) : ?><p class="note note--bad" role="alert"><?php echo esc_html( $error ); ?></p><?php endif; ?>
        <?php if ( $notice ) : ?><p class="note" role="status"><?php echo esc_html( $notice ); ?></p><?php endif; ?>
        <?php echo $form; ?>
        <?php if ( $screen === 'login' ) : ?>
            <h1>Sign in</h1>
            <label for="email">Email</label><input id="email" type="email" name="email" value="<?php echo esc_attr( $email ?? '' ); ?>" autocomplete="username" required>
            <label for="password">Password</label><input id="password" type="password" name="password" autocomplete="current-password" required>
            <button class="btn" name="do" value="login">Sign in</button>
            <p class="alt"><a href="<?php echo esc_url( self::url( array( 'forgot' => 1 ) ) ); ?>">Forgot your password?</a></p>
        <?php elseif ( $screen === 'forgot' ) : ?>
            <h1>New password</h1><p>We’ll email you a link to choose a new one.</p>
            <label for="email">Email</label><input id="email" type="email" name="email" autocomplete="username" required>
            <button class="btn" name="do" value="forgot">Email me a link</button>
            <p class="alt"><a href="<?php echo esc_url( self::url() ); ?>">Back to sign in</a></p>
        <?php else : ?>
            <h1>Choose your password</h1><p>At least <?php echo (int) self::MIN_PASS; ?> characters. Next time, sign in with your email address.</p>
            <input type="hidden" name="key" value="<?php echo esc_attr( $key ); ?>"><input type="hidden" name="login" value="<?php echo esc_attr( $login ); ?>">
            <label for="password">New password</label><input id="password" type="password" name="password" minlength="<?php echo (int) self::MIN_PASS; ?>" autocomplete="new-password" required>
            <button class="btn" name="do" value="password">Save and sign in</button>
        <?php endif; ?>
        </form>
    </div>
<?php elseif ( $screen === 'albums' ) :
    $groups = array( 'Ready to post' => array(), 'Finished' => array() );
    foreach ( $albums as $a ) $groups[ $a['info']['remaining'] === 0 ? 'Finished' : 'Ready to post' ][] = $a;
    if ( ! $albums ) : ?>
        <div class="empty"><h1>No albums yet</h1><p>Albums appear here once they are delivered and OK to post.</p></div>
    <?php endif;
    foreach ( $groups as $title => $list ) : if ( ! $list ) continue; ?>
        <h1><?php echo esc_html( $title ); ?></h1>
        <?php if ( $title === 'Finished' ) : ?><p class="lead">The photos allowed for these clients are used up. You can still download the ones already picked.</p><?php endif; ?>
        <div class="albums">
        <?php foreach ( $list as $a ) :
            $s = $a['session']; $pics = TwellerFlow2_Photo_Automation::album_pictures( $s ); $f = $pics['focus'] ?: array( 'x' => 50, 'y' => 25 );
            $type = TwellerFlow2_Photo_Automation::shoot_info( $s )['type']; ?>
            <a class="album" href="<?php echo esc_url( self::url( array( 'album' => (int) $s->id ) ) ); ?>">
                <span class="album__pic"><?php if ( $pics['photos'] ) : ?><img loading="lazy" alt="" src="<?php echo esc_url( self::url( array( 'preview' => $pics['photos'][0]['id'] ) ) ); ?>" style="object-position:<?php echo (float) $f['x']; ?>% <?php echo (float) $f['y']; ?>%"><?php endif; ?><b><?php echo (int) $s->photo_count; ?></b></span>
                <strong><?php echo esc_html( self::first_name( $s ) ); ?></strong>
                <span class="meta"><?php echo esc_html( implode( ' · ', array_filter( array( $type, $s->session_date ? mysql2date( 'j M Y', $s->session_date ) : '' ) ) ) ); ?></span>
                <span class="tag"><?php echo esc_html( $left( $a['info'] ) ); ?></span>
            </a>
        <?php endforeach; ?>
        </div>
    <?php endforeach;
else : $type = TwellerFlow2_Photo_Automation::shoot_info( $s )['type']; ?>
    <p class="back"><a href="<?php echo esc_url( self::url() ); ?>">‹ All albums</a></p>
    <h1><?php echo esc_html( self::first_name( $s ) . ( $type ? ' · ' . $type : '' ) ); ?></h1>
    <p class="lead"><span class="tag"><?php echo esc_html( $left( $info ) ); ?></span>
        <?php echo $info['limit'] === null ? 'Tap the photos you want.' : 'Tap the photos you want. Every photo you download counts as one of the ' . (int) $info['limit'] . ' this client allows. Downloading the same one again is free.'; ?></p>
    <div class="grid" id="grid">
    <?php foreach ( $photos as $n => $p ) : $done = in_array( (int) $p->id, $info['posted'], true ); ?>
        <div class="ph<?php echo $done ? ' ph--done' : ''; ?>" data-id="<?php echo (int) $p->id; ?>">
            <button class="ph__pick" aria-pressed="false" aria-label="Photo <?php echo $n + 1; ?><?php echo $done ? ', already picked before' : ''; ?>"><img loading="lazy" alt="" src="<?php echo esc_url( self::url( array( 'preview' => (int) $p->id ) ) ); ?>"><i aria-hidden="true">✓</i><?php if ( $done ) : ?><span class="ph__done">Used</span><?php endif; ?></button>
            <button class="ph__big" aria-label="View photo <?php echo $n + 1; ?> larger"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/></svg></button>
        </div>
    <?php endforeach; ?>
    </div>
    <div class="bar" id="bar"><span id="count" role="status">Nothing picked yet</span><button class="btn" id="get" disabled>Download</button></div>
    <dialog id="viewer" aria-label="Photo"><img alt=""><div class="viewer__bar"><button data-go="-1" aria-label="Previous photo">‹</button><button class="btn" id="viewer-pick">Pick this photo</button><button data-go="1" aria-label="Next photo">›</button></div><button class="viewer__x" aria-label="Close">×</button></dialog>
    <dialog id="ask"><h2></h2><p></p><div class="ask__btns"></div></dialog>
    <script>window.SP = <?php echo wp_json_encode( array( 'url' => self::url(), 'album' => (int) $s->id, 'nonce' => $nonce, 'remaining' => $info['remaining'], 'limit' => $info['limit'] ), JSON_HEX_TAG | JSON_HEX_AMP ); ?>;</script>
    <script src="<?php echo esc_url( $js ); ?>"></script>
<?php endif; ?>
</main>
</body>
</html>
