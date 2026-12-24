<?php
if ( ! defined( 'ABSPATH' ) ) exit;

class TwellerFlow2_Database {

    public static function create_tables() {
        global $wpdb;
        $charset_collate = $wpdb->get_charset_collate();

        $sessions_table = $wpdb->prefix . TWELLER_FLOW_2_TABLE_SESSIONS;
        $history_table  = $wpdb->prefix . TWELLER_FLOW_2_TABLE_STAGE_HISTORY;
        $notif_table    = $wpdb->prefix . TWELLER_FLOW_2_TABLE_NOTIFICATIONS;

        $sql_sessions = "CREATE TABLE $sessions_table (
            id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
            tracking_code varchar(120) NOT NULL,
            client_name varchar(255) NOT NULL,
            client_email varchar(255) DEFAULT '',
            client_phone varchar(50) DEFAULT '',
            package_type varchar(50) DEFAULT 'mini',
            session_type varchar(50) DEFAULT '',
            session_date date DEFAULT NULL,
            session_time time DEFAULT NULL,
            location varchar(255) DEFAULT '',
            members_count int DEFAULT 1,
            payment_status varchar(20) DEFAULT 'pending',
            deposit_amount decimal(10,2) DEFAULT 0,
            total_amount decimal(10,2) DEFAULT 0,
            payment_method varchar(50) DEFAULT '',
            current_stage varchar(50) DEFAULT 'booked',
            current_stage_index int DEFAULT 0,
            estimated_delivery date DEFAULT NULL,
            gallery_url varchar(500) DEFAULT '',
            folder_name varchar(255) DEFAULT '',
            photo_count int DEFAULT 0,
            notes text,
            surecart_order_id varchar(100) DEFAULT '',
            attribution text,
            created_at datetime DEFAULT CURRENT_TIMESTAMP,
            updated_at datetime DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (id),
            UNIQUE KEY tracking_code (tracking_code),
            KEY current_stage (current_stage),
            KEY session_date (session_date)
        ) $charset_collate;";

        $sql_history = "CREATE TABLE $history_table (
            id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
            session_id bigint(20) unsigned NOT NULL,
            stage varchar(50) NOT NULL,
            stage_index int NOT NULL,
            timestamp datetime DEFAULT CURRENT_TIMESTAMP,
            notes text,
            notified tinyint(1) DEFAULT 0,
            PRIMARY KEY (id),
            KEY session_id (session_id)
        ) $charset_collate;";

        $sql_notifications = "CREATE TABLE $notif_table (
            id bigint(20) unsigned NOT NULL AUTO_INCREMENT,
            session_id bigint(20) unsigned NOT NULL,
            type varchar(20) DEFAULT 'email',
            recipient varchar(255) NOT NULL,
            subject varchar(255) DEFAULT '',
            body text,
            status varchar(20) DEFAULT 'sent',
            sent_at datetime DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (id),
            KEY session_id (session_id)
        ) $charset_collate;";

        require_once( ABSPATH . 'wp-admin/includes/upgrade.php' );
        dbDelta( $sql_sessions );
        dbDelta( $sql_history );
        dbDelta( $sql_notifications );
    }

    public static function seed_defaults() {
        $defaults = array(
            'tweller_flow_2_stages' => array(
                'booked'     => array( 'label' => 'Reserved',     'client_label' => 'Reserved',        'icon' => 'calendar',     'notify' => true ),
                'confirmed'  => array( 'label' => 'Booking Confirmed', 'client_label' => 'Booking Confirmed', 'icon' => 'check-square', 'notify' => true ),
                'imported'   => array( 'label' => 'Imported',   'client_label' => 'Editing',       'icon' => 'download',     'notify' => false ),
                'culling'    => array( 'label' => 'Culling',    'client_label' => 'Select Photos for Editing', 'icon' => 'filter', 'notify' => false ),
                'culled'     => array( 'label' => 'Culled',     'client_label' => 'Editing',       'icon' => 'check-square', 'notify' => false ),
                'editing'    => array( 'label' => 'Editing',    'client_label' => 'Editing',       'icon' => 'edit-2',       'notify' => false ),
                'edited'     => array( 'label' => 'Edited',     'client_label' => 'Editing',       'icon' => 'check-circle', 'notify' => true ),
                'exporting'  => array( 'label' => 'Exporting',  'client_label' => 'Editing',       'icon' => 'package',      'notify' => false ),
                'exported'   => array( 'label' => 'Exported',   'client_label' => 'Editing',       'icon' => 'package',      'notify' => false ),
                'uploading'  => array( 'label' => 'Uploading',  'client_label' => 'Gallery Ready', 'icon' => 'upload',       'notify' => false ),
                'uploaded'   => array( 'label' => 'Uploaded',   'client_label' => 'Gallery Ready', 'icon' => 'upload',       'notify' => false ),
                'delivered'  => array( 'label' => 'Delivered',  'client_label' => 'Delivered',     'icon' => 'check-circle', 'notify' => true ),
            ),
            'tweller_flow_2_client_stages' => array(
                'Reserved', 'Booking Confirmed', 'Select Photos for Editing', 'Editing', 'Gallery Ready', 'Delivered'
            ),
            'tweller_flow_2_session_types' => array(
                'mommy_and_me'    => array( 'name' => 'Mommy & Me', 'description' => 'Just mom and baby/kid.', 'allowed_packages' => array('mini', 'full', 'extended') ),
                'mommy_and_us'    => array( 'name' => 'Mommy & Us', 'description' => 'Mom and her entire family.', 'allowed_packages' => array('mini', 'full', 'extended') ),
                'one_year'        => array( 'name' => '1 Year Photos', 'description' => 'Capture the first milestone.', 'allowed_packages' => array('mini', 'full', 'extended') ),
                'family'          => array( 'name' => 'Family Portraits', 'description' => 'Beautiful family memories.', 'allowed_packages' => array('mini', 'full', 'extended') ),
                'headshots'       => array( 'name' => 'Headshots', 'description' => 'Professional headshots.', 'allowed_packages' => array('mini', 'full', 'extended') ),
                'maternity'       => array( 'name' => 'Maternity', 'description' => 'Celebrate expecting a new life.', 'allowed_packages' => array('mini', 'full', 'extended') ),
                'grads'           => array( 'name' => 'Grads', 'description' => 'Celebrate your graduation.', 'allowed_packages' => array('mini', 'full', 'extended') ),
                'cake_smashes'    => array( 'name' => 'Cake Smashes', 'description' => 'Messy fun for their birthday.', 'allowed_packages' => array('full') ),
                'events'          => array( 'name' => 'Events', 'description' => 'Birthdays, Showers, Graduations.', 'allowed_packages' => array('event_2hr', 'event_3hr', 'event_4hr') ),
                'weddings'        => array( 'name' => 'Weddings', 'description' => 'Send us an inquiry for your big day!', 'allowed_packages' => array() ),
            ),
            'tweller_flow_2_packages' => array(
                'mini' => array(
                    'name'     => 'Mini Session',
                    'duration' => 30, // in minutes
                    'images'   => 20,
                    'members'  => 4,
                    'price'    => 500,
                    'old_price'=> 550,
                    'features' => array('Up to 30 minutes', '20 fully edited images', 'All digital copies included', 'Studio or on-location')
                ),
                'full' => array(
                    'name'     => 'Full Session',
                    'duration' => 60,
                    'images'   => 30,
                    'members'  => 8,
                    'price'    => 700,
                    'old_price'=> 750,
                    'features' => array('Up to 1 hour', '30 fully edited images', 'All digital copies included', 'Studio or on-location', 'Outfit change included')
                ),
                'extended' => array(
                    'name'     => 'Extended Session',
                    'duration' => 120,
                    'images'   => 50,
                    'members'  => 10,
                    'price'    => 900,
                    'old_price'=> 1050,
                    'features' => array('Up to 2 hours', '50+ fully edited images', 'All digital copies included', 'Studio or on-location', 'Multiple outfit changes')
                ),
                'event_1hr' => array(
                    'name'     => '1 Hour Event Coverage',
                    'duration' => 60,
                    'images'   => 999,
                    'members'  => 50,
                    'price'    => 550,
                    'old_price'=> 0,
                    'features' => array('Unlimited edited images', 'Candid moments & group shots', 'Perfect for intimate gatherings')
                ),
                'event_2hr' => array(
                    'name'     => '2 Hour Event Coverage',
                    'duration' => 120,
                    'images'   => 999,
                    'members'  => 50,
                    'price'    => 650,
                    'old_price'=> 0,
                    'features' => array('Unlimited edited images', 'Full event storytelling', 'Great for medium-sized parties')
                ),
                'event_3hr' => array(
                    'name'     => '3 Hour Event Coverage',
                    'duration' => 180,
                    'images'   => 999,
                    'members'  => 50,
                    'price'    => 900,
                    'old_price'=> 0,
                    'features' => array('Unlimited edited images', 'Comprehensive coverage', 'Ideal for large celebrations')
                ),
                'event_4hr' => array(
                    'name'     => '4 Hour Event Coverage',
                    'duration' => 240,
                    'images'   => 999,
                    'members'  => 50,
                    'price'    => 1150,
                    'old_price'=> 0,
                    'features' => array('Unlimited edited images', 'Non-stop documentation', 'Best for major events')
                ),
            ),
            'tweller_flow_2_banking' => "Account Number: 2430006\nName: Tweller Studios\nBank: FCB\nBusiness savings\n\nPlease send a picture of the transaction to confirm.",
            'tweller_flow_2_smtp' => array(
                'host'       => 'smtp.zoho.com',
                'port'       => 465,
                'encryption' => 'ssl',
                'username'   => '',
                'password'   => '',
                'from_name'  => 'Tweller Studios',
                'from_email' => '',
            ),
            'tweller_flow_2_delivery_days' => 14,
        );

        foreach ( $defaults as $key => $value ) {
            if ( $key === 'tweller_flow_2_stages' || $key === 'tweller_flow_2_client_stages' ) {
                // Pipeline stages are code-driven — always refresh
                update_option( $key, $value );
            } elseif ( $key === 'tweller_flow_2_packages' || $key === 'tweller_flow_2_session_types' ) {
                // Offerings are admin-editable (Tweller Bookings > Offerings):
                // seed once, never overwrite customizations on update
                if ( get_option( $key ) === false ) {
                    add_option( $key, $value );
                }
            } elseif ( get_option( $key ) === false ) {
                add_option( $key, $value );
            }
        }
    }

    /** Bump to re-apply apply_event_pricing() once more on the next load. */
    const EVENT_PRICING_REV = 1;

    /**
     * One-time update of the stored event packages (Dec 2026):
     * 2-hour event TT$650, 3-hour event TT$900, and the 1-hour event taken
     * off every session type's menu. The 1-hour package itself is kept, so
     * bookings already made with it still show its name and length, and it
     * can be ticked back on in Offerings. Runs once per revision; after that
     * Offerings edits are never overwritten.
     */
    public static function apply_event_pricing() {
        if ( (int) get_option( 'tweller_flow_2_event_pricing_rev', 0 ) >= self::EVENT_PRICING_REV ) return;

        $packages = get_option( 'tweller_flow_2_packages', array() );
        $types    = get_option( 'tweller_flow_2_session_types', array() );
        if ( ! is_array( $packages ) || ! $packages || ! is_array( $types ) ) return; // not seeded yet

        // Find the event packages by key, falling back to "an event package
        // of that length" in case they were re-created under another key.
        $find = function ( $key, $minutes ) use ( $packages ) {
            $found = isset( $packages[ $key ] ) ? array( $key ) : array();
            if ( ! $found ) {
                foreach ( $packages as $k => $p ) {
                    if ( (int) ( $p['duration'] ?? 0 ) === $minutes && stripos( (string) ( $p['name'] ?? '' ), 'event' ) !== false ) $found[] = $k;
                }
            }
            return $found;
        };

        $log = array();
        foreach ( array( array( 'event_2hr', 120, 650 ), array( 'event_3hr', 180, 900 ) ) as $row ) {
            list( $key, $minutes, $price ) = $row;
            foreach ( $find( $key, $minutes ) as $k ) {
                $packages[ $k ]['price'] = $price;
                // A "was" price at or below the new one would read as a fake sale.
                if ( isset( $packages[ $k ]['old_price'] ) && (float) $packages[ $k ]['old_price'] <= $price ) {
                    $packages[ $k ]['old_price'] = 0;
                }
                $log[] = ( $packages[ $k ]['name'] ?? $k ) . ' → TT$' . $price;
            }
        }

        $one_hour = $find( 'event_1hr', 60 );
        foreach ( $types as $tk => $t ) {
            if ( empty( $t['allowed_packages'] ) || ! is_array( $t['allowed_packages'] ) ) continue;
            $kept = array_values( array_diff( $t['allowed_packages'], $one_hour ) );
            if ( count( $kept ) !== count( $t['allowed_packages'] ) ) {
                $types[ $tk ]['allowed_packages'] = $kept;
                $log[] = '1-hour event removed from ' . ( $t['name'] ?? $tk );
            }
        }

        update_option( 'tweller_flow_2_packages', $packages );
        update_option( 'tweller_flow_2_session_types', $types );
        update_option( 'tweller_flow_2_event_pricing_rev', self::EVENT_PRICING_REV );
        update_option( 'tweller_flow_2_event_pricing_log', array( 'at' => current_time( 'mysql' ), 'changes' => $log ), false );
    }

    /** Bump to raise the stored packages once more on the next load. */
    const PHOTO_LIMITS_REV = 1;

    /**
     * One-time update (Dec 2026): 20 photos with every mini session, 30 with
     * every full one, the Christmas ones too. Only ever up. Clients who sent
     * their choices already are priced again, so they can add up to the new
     * number for free. Shoots whose gallery is already out keep the number
     * they had. After this, Offerings decides again.
     */
    public static function apply_photo_limits() {
        if ( (int) get_option( 'tweller_flow_2_photo_limits_rev', 0 ) >= self::PHOTO_LIMITS_REV ) return;
        $packages = get_option( 'tweller_flow_2_packages', array() );
        if ( ! is_array( $packages ) || ! $packages ) return; // not seeded yet

        // Two visitors at the same moment: only one of them does it
        if ( ! add_option( 'tweller_flow_2_photo_limits_lock', time(), '', false ) ) {
            if ( time() - (int) get_option( 'tweller_flow_2_photo_limits_lock' ) < 300 ) return;
            update_option( 'tweller_flow_2_photo_limits_lock', time(), false );
        }

        $was = array();
        foreach ( $packages as $key => $p ) {
            $name = str_replace( '_', ' ', $key ) . ' ' . ( $p['name'] ?? '' );
            $to   = preg_match( '/\bmini\b/i', $name ) ? 20 : ( preg_match( '/\bfull\b/i', $name ) ? 30 : 0 );
            $old  = (int) ( $p['images'] ?? 0 );
            if ( ! $to || $old >= $to ) continue;
            $was[ $key ] = $old;
            $packages[ $key ]['images'] = $to;
            // "10 fully edited images" in the list of what is included
            $say = function ( $t ) use ( $old, $to ) { return preg_replace( '/^' . $old . '\+?(?=\s.*\b(images|photos|pictures)\b)/i', (string) $to, (string) $t ); };
            $packages[ $key ]['features'] = array_map( $say, (array) ( $p['features'] ?? array() ) );
            if ( isset( $p['badge'] ) ) $packages[ $key ]['badge'] = $say( $p['badge'] );
        }

        global $wpdb;
        $again = array();
        $log   = array( 'at' => current_time( 'mysql' ), 'packages' => $was, 'kept' => array(), 'again' => array() );
        if ( $was ) {
            $in   = implode( ',', array_fill( 0, count( $was ), '%s' ) );
            $rows = $wpdb->get_results( $wpdb->prepare( "SELECT * FROM {$wpdb->prefix}tweller_sessions WHERE package_type IN ($in)", array_keys( $was ) ) );
            foreach ( $rows as $s ) {
                $own  = (int) get_option( 'tweller_culling_included_' . $s->id, 0 );
                $old  = $was[ $s->package_type ];
                $sent = get_option( 'tweller_culling_submitted_' . $s->id, false );
                if ( $sent && in_array( $s->current_stage, array( 'uploaded', 'delivered' ), true ) ) {
                    if ( ! $own ) update_option( 'tweller_culling_included_' . $s->id, $old, false );
                    $log['kept'][] = $s->tracking_code;
                    continue;
                }
                // More than the old package, but less than the new one
                if ( $own >= $old && $own && $own < (int) $packages[ $s->package_type ]['images'] ) delete_option( 'tweller_culling_included_' . $s->id );
                if ( $sent ) $again[] = $s;
            }
            update_option( 'tweller_flow_2_packages', $packages );
        }
        update_option( 'tweller_flow_2_photo_limits_rev', self::PHOTO_LIMITS_REV );
        foreach ( $again as $s ) {
            TwellerFlow2_Studio::price_again( $s );
            $log['again'][] = $s->tracking_code;
        }
        update_option( 'tweller_flow_2_photo_limits_log', $log, false );
        delete_option( 'tweller_flow_2_photo_limits_lock' );
    }

    public static function get_stages() {
        return get_option( 'tweller_flow_2_stages', array() );
    }

    public static function get_stage_keys() {
        return array_keys( self::get_stages() );
    }

    public static function get_client_stages() {
        return get_option( 'tweller_flow_2_client_stages', array() );
    }

    public static function get_client_stage( $internal_stage ) {
        $stages = self::get_stages();
        if ( isset( $stages[ $internal_stage ] ) ) {
            return $stages[ $internal_stage ]['client_label'];
        }
        return 'Unknown';
    }

    public static function get_client_stage_index( $internal_stage ) {
        $client_stages = self::get_client_stages();
        $client_label  = self::get_client_stage( $internal_stage );
        $index = array_search( $client_label, $client_stages );
        return $index !== false ? $index : 0;
    }
}
