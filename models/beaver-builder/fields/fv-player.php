<?php

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

/**
 * Beaver Builder "fv-player" field
 *
 * Beaver Builder 2 includes this file once and uses it as a wp.template() JavaScript template,
 * so use data.name and data.value here, not PHP variables.
 *
 * Uses the same markup as the FV Player Video Custom Fields, so the FV Player Editor knows how to load and store the shortcode:
 * .fv-player-editor-field and .fv-player-editor-button wrapped in .fv-player-editor-wrapper
 */
?>
<# var fvKey = _.uniqueId( 'fv-player-beaver-builder-' ); #>
<div class="fv-player-editor-wrapper fv-player-beaver-builder-field" data-key="{{fvKey}}">
	<input class="attachement-shortcode fv-player-editor-field" name="{{data.name}}" type="hidden" value="{{data.value}}" />

	<div class="edit-video"<# if ( ! data.value ) { #> style="display:none"<# } #>>
		<button type="button" class="fl-builder-button fl-builder-button-primary fv-player-editor-button"><?php esc_html_e( 'Edit Video', 'fv-player' ); ?></button>
		<button type="button" class="fl-builder-button fv-player-editor-remove"><?php esc_html_e( 'Remove Video', 'fv-player' ); ?></button>
	</div>

	<div class="add-video"<# if ( data.value ) { #> style="display:none"<# } #>>
		<button type="button" class="fl-builder-button fl-builder-button-primary fv-player-editor-button"><?php esc_html_e( 'Add Video', 'fv-player' ); ?></button>
	</div>
</div>
