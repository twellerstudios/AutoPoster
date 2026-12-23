<?php
if ( ! defined( 'ABSPATH' ) ) exit;
/**
 * The 3D Christmas tree page (see TwellerFlow2_Trees::route). A page of its
 * own, without the theme: the scene fills the phone.
 *
 * @var string      $slug '' on /send-a-gift/
 * @var object|null $tree
 */
$base    = TWELLER_FLOW_2_PLUGIN_URL . 'public/';
$ver     = rawurlencode( TWELLER_FLOW_2_VERSION );
$missing = $slug !== '' && ! $tree;
$owner   = $tree ? $tree->name : '';
$title   = $tree ? $owner . ( preg_match( '/s$/iu', $owner ) ? "'" : "'s" ) . ' Christmas tree' : "It's the Thought That Counts: send a gift, or get some of your own";
$desc    = $tree ? "It's the thought that counts. Wrap a gift for $owner and leave it under the tree." : 'Put up a Christmas tree, share the link, and let family and friends wrap you virtual gifts. Free, no account.';
$cta     = TwellerFlow2_Trees::cta();
$config  = array(
    'rest'    => untrailingslashit( rest_url( TwellerFlow2_Trees::NS ) ),
    'home'    => TwellerFlow2_Trees::url(),
    'slug'    => $tree ? $tree->slug : '',
    'missing' => $missing,
    'emails'  => ! empty( TwellerFlow2_Trees::settings()['emails'] ),
    'needEmail' => ! empty( TwellerFlow2_Trees::settings()['need_email'] ),
    'photos'  => TwellerFlow2_Trees::photos_on(),
    'cta'     => $cta,
    'studio'  => home_url( '/' ),
);
?><!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
<title><?php echo esc_html( $title ); ?></title>
<meta name="description" content="<?php echo esc_attr( $desc ); ?>">
<?php if ( $slug !== '' ) : // people's own trees stay out of search results ?>
<meta name="robots" content="noindex, nofollow">
<?php else : ?>
<link rel="canonical" href="<?php echo esc_url( TwellerFlow2_Trees::url() ); ?>">
<?php endif; ?>
<meta name="theme-color" content="#1c4033">
<meta name="color-scheme" content="only light">
<meta name="darkreader-lock">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Tweller Studios">
<meta property="og:title" content="<?php echo esc_attr( $title ); ?>">
<meta property="og:description" content="<?php echo esc_attr( $desc ); ?>">
<meta property="og:url" content="<?php echo esc_url( TwellerFlow2_Trees::url( $tree ? $tree->slug : '' ) ); ?>">
<meta property="og:image" content="<?php echo esc_url( $base . 'img/tree-og.jpg?ver=' . $ver ); ?>">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<?php wp_site_icon(); ?>
<link rel="preload" href="<?php echo esc_url( $base . 'landing/fonts/playfair-display-latin-800-normal.woff2' ); ?>" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="<?php echo esc_url( $base . 'css/tree.css?ver=' . $ver ); ?>">
</head>
<body data-room="dusk">
<div id="app" data-tree-app>
    <canvas id="scene" aria-hidden="true"></canvas>
    <div class="loading" id="loading"><svg viewBox="0 0 48 60" width="48" height="60" aria-hidden="true"><path d="M24 4 10 23h7L6 38h9L4 52h40L33 38h9L31 23h7z"/></svg><p>Untangling the lights</p></div>
    <header class="top" id="top"></header>
    <div class="headline" id="headline"></div>
    <p class="cue" id="cue" aria-live="polite"></p>
    <main class="panel" id="panel"></main>
    <div class="toast" id="toast" role="status" aria-live="polite"></div>
</div>
<noscript><p class="nojs">This page needs JavaScript to put up the tree. <a href="<?php echo esc_url( home_url( '/' ) ); ?>">Go to Tweller Studios</a></p></noscript>
<script>window.TWELLER_TREE = <?php echo wp_json_encode( $config, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT ); ?>;</script>
<script src="<?php echo esc_url( $base . 'js/tree.js?ver=' . $ver ); ?>" defer></script>
</body>
</html>
