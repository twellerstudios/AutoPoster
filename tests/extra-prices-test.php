<?php
// Extra photos: 1 for TT$50, 5 for TT$200, 10 for TT$350, all of them for TT$450.
//   WP_LOAD=/path/to/wp-load.php php tests/extra-prices-test.php
require getenv( 'WP_LOAD' );
$fails = 0;
function ok( $c, $m ) { global $fails; echo ( $c ? 'PASS ' : 'FAIL ' ) . "$m\n"; if ( ! $c ) $fails++; }
$S = 'TwellerFlow2_Studio';
$had = get_option( 'tweller_extra_photo_prices', null );
delete_option( 'tweller_extra_photo_prices' );
foreach ( array( 0 => 0, 1 => 50, 2 => 100, 3 => 150, 4 => 200, 5 => 200, 6 => 250, 8 => 350, 9 => 350, 10 => 350, 11 => 400, 12 => 450, 15 => 450, 30 => 450, 200 => 450 ) as $n => $want )
    ok( $S::extras_cost( $n ) == $want, "$n extras cost $want, got " . $S::extras_cost( $n ) );
ok( $S::extra_prices_text() === 'TT$50 for one, 5 for TT$200, 10 for TT$350, all for TT$450', $S::extra_prices_text() );

global $wpdb;
$row = $wpdb->get_row( "SELECT * FROM {$wpdb->prefix}tweller_sessions WHERE package_type = 'mini' ORDER BY id DESC LIMIT 1" );
$pk = $packages = get_option( 'tweller_flow_2_packages' );
$pk['mini']['extra_price'] = 30; $pk['mini']['all_photos_price'] = 200;   // what an older version saved
update_option( 'tweller_flow_2_packages', $pk );
$p = $S::pricing( $row );
ok( $p['extra_each'] == 50 && $p['extra_prices']->{5} == 200, 'prices saved by an older version are not used' );
$q = $S::quote( $row, $p['included'] + 4, false, $p['included'] + 12 );
ok( $q['amount'] == 200 && $q['extra'] == 4 && $q['tier'] === 'per_photo', 'four extras are charged as a five' );
$q = $S::quote( $row, 3, true, $p['included'] + 40 );
ok( $q['amount'] == 450 && $q['tier'] === 'bundle', 'every photo is 450 for a big shoot' );
$q = $S::quote( $row, 3, true, $p['included'] + 2 );
ok( $q['amount'] == 100, 'and less when there are only two more to have' );
$q = $S::quote( $row, 3, true, $p['included'] );
ok( $q['amount'] == 0 && $q['tier'] === 'none', 'every photo is free when the package holds them all' );
// More later costs only the difference
$key = 'tweller_culling_upsell_' . $row->id; $before = get_option( $key, null ); delete_option( $key );
$S::record_extras( $row, $S::quote( $row, $p['included'] + 4, false, 99 ), $p['included'] + 4 );
$S::mark_extras_paid( $row, 200, 'cash' );
$e = $S::record_extras( $row, $S::quote( $row, $p['included'] + 5, false, 99 ), $p['included'] + 5, 'addon' );
ok( $e['due'] == 0, 'the fifth photo costs nothing after paying for four' );
$e = $S::record_extras( $row, $S::quote( $row, $p['included'] + 10, false, 99 ), $p['included'] + 10, 'addon' );
ok( $e['due'] == 150, 'five more after that cost the difference' );
$before === null ? delete_option( $key ) : update_option( $key, $before );
update_option( 'tweller_extra_photo_prices', array( 1 => 0, 5 => 100, 10 => 0, 'all' => 0 ) );
ok( $S::extras_cost( 1 ) == 100 && $S::extras_cost( 6 ) == 200 && $S::extra_prices_text() === '5 for TT$100', 'a price of 0 is not offered' );
$had === null ? delete_option( 'tweller_extra_photo_prices' ) : update_option( 'tweller_extra_photo_prices', $had );
update_option( 'tweller_flow_2_packages', $packages );
echo $fails ? "$fails FAILED\n" : "ALL PASS\n"; exit( $fails ? 1 : 0 );
