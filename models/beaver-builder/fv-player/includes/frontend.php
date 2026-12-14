<?php

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * FV Player module output
 *
 * @var FV_Player_Beaver_Builder_Module $module
 * @var string                          $id
 * @var object                          $settings
 */

$fv_player_shortcode = FV_Player_Beaver_Builder::get_shortcode( isset( $settings->shortcode ) ? $settings->shortcode : '' );

if ( $fv_player_shortcode ) {
	echo '<div class="fv-player-beaver-builder">' . do_shortcode( $fv_player_shortcode ) . '</div>'; // phpcs:ignore WordPress.Security.EscapeOutput.OutputNotEscaped -- FV Player HTML

} elseif ( FV_Player_Beaver_Builder::is_builder_active() ) {
	echo '<div class="fv-player-beaver-builder-placeholder" style="padding: 40px 20px; text-align: center; border: 2px dashed #ccc; background: #f7f7f7; color: #555">' . esc_html__( 'FV Player: Click here to add a video.', 'fv-player' ) . '</div>';
}
