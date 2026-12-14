<?php

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * FV Player module for Beaver Builder.
 *
 * Settings are registered in FV_Player_Beaver_Builder::register_module(),
 * the output is in includes/frontend.php.
 *
 * @disregard P1009 Undefined type
 */
class FV_Player_Beaver_Builder_Module extends FLBuilderModule {

	public function __construct() {
		parent::__construct(
			array(
				'name'            => __( 'FV Player', 'fv-player' ),
				'description'     => __( 'Video player with playlists, video ads and video hosting.', 'fv-player' ),
				'category'        => __( 'Media', 'fl-builder' ), // phpcs:ignore WordPress.WP.I18n.TextDomainMismatch -- we want to use the Beaver Builder Media category
				'dir'             => __DIR__ . '/',
				'url'             => plugins_url( '/', __FILE__ ),
				'icon'            => 'format-video.svg',
				'partial_refresh' => true,

				// Do not put the rendered player HTML into post_content when the layout is saved
				'editor_export'   => false,
			)
		);
	}
}
