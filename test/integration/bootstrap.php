<?php
/**
 * Bootstrap the plugin unit testing environment.
 *
 * Edit 'active_plugins' setting below to point to your main plugin file.
 *
 * @package wordpress-plugin-tests
 */

/**
 * PLEASE NOTE - before this can be used, please checkout the latest WP TestSuite
 * by using "svn checkout http://develop.svn.wordpress.org/trunk/ testSuite" and rename
 * files "wp-config-sample.php" and "wp-tests-config-sample.php" by removing the "-sample"
 * part from it. Then update those files to contain an EMPTY database and login information,
 * as these tests will create a NEW WP INSTALLATION AND WIPE OUT EVERYTHING THERE IS IN THE DB.
 *
 * Also, please make sure to update the value of "WP_PHP_BINARY" constant to point to your PHP binary.
 */

include_once("../../vendor/yoast/phpunit-polyfills/phpunitpolyfills-autoload.php");

// let whoever is listening know we're in test mode
define('PHPUnitTestMode', true);

// If the develop repo location is defined (as WP_DEVELOP_DIR), use that
// location. Otherwise, we'll just assume that this plugin is installed in a
// WordPress develop SVN checkout.

if( false !== getenv( 'WP_DEVELOP_DIR' ) ) {
	$fv_player_tests_dir = getenv( 'WP_DEVELOP_DIR' ) . '/tests/phpunit';
} else {
	$fv_player_tests_dir = '../testSuite/tests/phpunit';
}

// Gives us tests_add_filter()
require_once $fv_player_tests_dir . '/includes/functions.php';

/**
 * Load FV Player while WordPress loads, the 'active_plugins' above does not do it as FV Player
 * is not in the WP_PLUGIN_DIR of the test suite.
 *
 * It has to happen before the first test class starts, as WP_UnitTestCase_Base::set_up_before_class()
 * takes a snapshot of the options table and restores it after each test class. If FV Player
 * created its 'fvwpflowplayer' option later, it would be deleted after the first test class.
 */
tests_add_filter(
	'muplugins_loaded',
	function() {
		require_once dirname( __DIR__, 2 ) . '/fv-player.php';
	}
);

require $fv_player_tests_dir . '/includes/bootstrap.php';
