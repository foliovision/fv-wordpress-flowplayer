<?php

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Beaver Builder support
 *
 * - "FV Player" module with a field which opens the FV Player Editor
 * - "Player" button for the Beaver Builder Text Editor module
 *
 * The Beaver Builder editor runs on the front-end, so we have to load the FV Player Editor code ourselves,
 * similar to the [fvplayer_editor] shortcode.
 */
class FV_Player_Beaver_Builder {

	function __construct() {
		add_action( 'init', array( $this, 'register_module' ) );

		add_filter( 'fl_builder_custom_fields', array( $this, 'custom_fields' ) );

		/**
		 * Beaver Builder 2.10+ uses two requests:
		 * - ?fl_builder_ui is the top level UI with the panels and settings. It clears the script queue at the end
		 *   of wp_enqueue_scripts and then runs fl_builder_ui_enqueue_scripts for scripts which belong there.
		 * - ?fl_builder_ui_iframe is the layout in an iframe.
		 *
		 * The legacy UI without iframe uses a single request.
		 */
		add_action( 'fl_builder_ui_enqueue_scripts', array( $this, 'load_editor' ) );
		add_action( 'wp_enqueue_scripts', array( $this, 'wp_enqueue_scripts' ), 20 );

		add_filter( 'body_class', array( $this, 'body_class' ) );

		add_action( 'media_buttons', array( $this, 'media_button' ), 11 );	}

	/**
	 * @return bool Is it the layout iframe of the Beaver Builder 2.10+ UI?
	 */
	public static function is_iframe_request() {
		return isset( $_GET['fl_builder_ui_iframe'] ); // phpcs:ignore WordPress.Security.NonceVerification.Recommended
	}

	/**
	 * @return bool Is it the top level UI of the Beaver Builder 2.10+ UI?
	 */
	public static function is_ui_request() {
		return isset( $_GET['fl_builder_ui'] ); // phpcs:ignore WordPress.Security.NonceVerification.Recommended
	}

	function wp_enqueue_scripts() {
		if ( ! self::is_builder_active() ) {
			return;
		}

		// Do not delay the FV Player scripts until user interaction, see fv_player_js_loader_mark_scripts()
		do_action( 'fv_player_skip_js_optimize' );

		/**
		 * In the layout iframe we only make sure the player scripts load,
		 * as the layout might have no player when it loads.
		 */
		if ( self::is_iframe_request() ) {
			add_action( 'wp_footer', array( $this, 'force_player_scripts' ), 5 );
			add_action( 'wp_footer', array( $this, 'iframe_player_loader' ), 25 );

		// Legacy UI without iframe, the top level UI uses fl_builder_ui_enqueue_scripts
		} elseif ( ! self::is_ui_request() ) {
			$this->load_editor();
		}
	}

	/**
	 * @return bool Is the Beaver Builder editor active for the current request?
	 */
	public static function is_builder_active() {
		return class_exists( 'FLBuilderModel' ) && FLBuilderModel::is_builder_active();
	}

	/**
	 * Get the first [fvplayer] shortcode out of the module setting, so that the field cannot be used to put in anything else.
	 *
	 * @param string $value The module setting value.
	 *
	 * @return string The shortcode or empty string.
	 */
	public static function get_shortcode( $value ) {
		if ( ! is_string( $value ) || false === stripos( $value, '[fvplayer' ) ) {
			return '';
		}

		if ( ! preg_match_all( '/' . get_shortcode_regex( array( 'fvplayer' ) ) . '/', $value, $matches, PREG_SET_ORDER ) ) {
			return '';
		}

		foreach ( $matches as $match ) {
			// Escaped shortcode like [[fvplayer]] is not a player
			if ( '[' === $match[1] && ']' === $match[6] ) {
				continue;
			}

			return $match[0];
		}

		return '';
	}

	function register_module() {
		if ( ! class_exists( 'FLBuilder' ) || ! class_exists( 'FLBuilderModule' ) ) {
			return;
		}

		// Beaver Builder uses the module class file name as the module slug which is stored in the layout data, so it must not change
		require_once __DIR__ . '/beaver-builder/fv-player/fv-player.php';

		FLBuilder::register_module(
			'FV_Player_Beaver_Builder_Module',
			array(
				'general' => array(
					'title'    => __( 'Video', 'fv-player' ),
					'sections' => array(
						'general' => array(
							'title'  => '',
							'fields' => array(
								'shortcode' => array(
									'type'    => 'fv-player',
									'label'   => '',
									'preview' => array(
										'type' => 'refresh',
									),
								),
							),
						),
					),
				),
			)
		);
	}

	/**
	 * Register the "fv-player" field type which holds the shortcode and has the buttons to open the FV Player Editor.
	 */
	function custom_fields( $fields ) {
		$fields['fv-player'] = __DIR__ . '/beaver-builder/fields/fv-player.php';
		return $fields;
	}

	/**
	 * Load the FV Player Editor where the Beaver Builder settings panel is.
	 */
	function load_editor() {
		static $loaded = false;

		if ( $loaded || ! self::is_builder_active() ) {
			return;
		}
		$loaded = true;

		do_action( 'fv_player_skip_js_optimize' );

		// The editor is on the front-end, so it would not show "Pick existing player" otherwise, see view/wizard.php
		add_filter( 'fv_player_editor_show_pick_existing_player', '__return_true' );

		// Same as the [fvplayer_editor] shortcode as the editor code is only loaded for wp-admin
		include_once ABSPATH . '/wp-admin/includes/plugin.php';
		include_once __DIR__ . '/../controller/editor.php';

		if ( version_compare( phpversion(), '5.5.0' ) != -1 ) {
			include_once __DIR__ . '/media-browser.php';
		}

		if ( function_exists( 'FV_Player_Pro' ) && method_exists( 'FV_Player_Pro', 'include_vimeo_media_browser' ) ) {
			FV_Player_Pro()->include_vimeo_media_browser( true );
		}

		do_action( 'fvplayer_editor_load' );

		wp_enqueue_media();

		fv_player_shortcode_editor_scripts_enqueue();

		// WordPress only sets ajaxurl in wp-admin
		wp_add_inline_script( 'fvwpflowplayer-shortcode-editor', 'window.ajaxurl = window.ajaxurl || ' . wp_json_encode( admin_url( 'admin-ajax.php' ) ) . ';', 'before' );

		wp_enqueue_script(
			'fv-player-beaver-builder-editor',
			plugins_url( 'js/fv-player-beaver-builder-editor.js', dirname( __FILE__ ) ),
			array( 'jquery', 'fvwpflowplayer-shortcode-editor' ),
			filemtime( plugin_dir_path( __FILE__ ) . '../js/fv-player-beaver-builder-editor.js' ),
			true
		);

		wp_add_inline_style( 'fvwpflowplayer-shortcode-editor', $this->get_editor_css() );

		// Priority below 9 to run before flowplayer_prepare_scripts() so that it loads the player scripts
		add_action( 'wp_footer', array( $this, 'editor_footer' ), 5 );
	}

	/**
	 * Output the FV Player Editor HTML.
	 *
	 * We make sure the global $post is the post edited with Beaver Builder,
	 * as the FV Player Editor stores it as the post where the player is embedded.
	 */
	function editor_footer() {
		global $post;

		$original_post = $post;

		$post_id = FLBuilderModel::get_post_id();
		if ( $post_id ) {
			$post = get_post( $post_id ); // phpcs:ignore WordPress.WP.GlobalVariablesOverride.Prohibited
		}

		fv_wp_flowplayer_edit_form_after_editor();

		$post = $original_post; // phpcs:ignore WordPress.WP.GlobalVariablesOverride.Prohibited
	}

	/**
	 * Make flowplayer_prepare_scripts() load the player scripts even if there is no player on the page yet.
	 */
	function force_player_scripts() {
		global $fv_fp, $fv_fp_scripts;

		if ( ! is_array( $fv_fp_scripts ) ) {
			$fv_fp_scripts = array(); // phpcs:ignore WordPress.WP.GlobalVariablesOverride.Prohibited
		}
		$fv_fp_scripts['fv_player_beaver_builder'] = array( 'load' => true ); // phpcs:ignore WordPress.WP.GlobalVariablesOverride.Prohibited

		$fv_fp->load_hlsjs = true;
		$fv_fp->load_dash  = true;
	}

	/**
	 * Start the players which Beaver Builder puts into the layout iframe when a module is re-rendered.
	 *
	 * FV Player does that on jQuery ajaxComplete, but the Beaver Builder Ajax runs in the parent window,
	 * so the iframe does not see it.
	 */
	function iframe_player_loader() {
		?>
<script>
( function() {
	if ( typeof MutationObserver === 'undefined' ) {
		return;
	}

	var timer = false;

	new MutationObserver( function( mutations ) {
		for ( var i = 0; i < mutations.length; i++ ) {
			for ( var j = 0; j < mutations[ i ].addedNodes.length; j++ ) {
				var node = mutations[ i ].addedNodes[ j ];
				if ( node.nodeType === 1 && ( node.classList.contains( 'flowplayer' ) || node.querySelector( '.flowplayer' ) ) ) {
					clearTimeout( timer );
					timer = setTimeout( function() {
						if ( typeof fv_player_load === 'function' ) {
							fv_player_load();
						}
					}, 50 );
					return;
				}
			}
		}
	} ).observe( document.body, { childList: true, subtree: true } );
} )();
</script>
		<?php
	}

	function body_class( $classes ) {
		if ( self::is_builder_active() ) {
			$classes[] = 'fv-player-beaver-builder-active';
		}
		return $classes;
	}

	/**
	 * "Player" button for the Beaver Builder Text Editor module.
	 *
	 * flowplayer_add_media_button() only shows it on the wp-admin post editing screens.
	 */
	function media_button() {
		// Note: In Beaver Builder 2.10+ the editor HTML comes from the FLBuilderConfig.wp_editor of the layout iframe, so we must output the button there too
		if ( ! self::is_builder_active() ) {
			return;
		}

		echo '<a title="' . esc_attr__( 'Add FV Player', 'fv-player' ) . '" href="#" class="button fv-wordpress-flowplayer-button"><span></span> ' . esc_html__( 'Player', 'fv-player' ) . '</a>';
	}

	/**
	 * Put the FV Player Editor above the Beaver Builder panels and lightboxes,
	 * but below the WordPress Media Library modal (z-index: 160000) which it opens.
	 */
	private function get_editor_css() {
		return '
body.fv-player-beaver-builder-active #fv-player-editor-backdrop { z-index: 150000; }
body.fv-player-beaver-builder-active #fv-player-editor-modal { z-index: 150001; }
.fv-player-beaver-builder-field .add-video,
.fv-player-beaver-builder-field .edit-video { display: flex; flex-wrap: wrap; gap: 8px; }
';
	}

}

new FV_Player_Beaver_Builder;
