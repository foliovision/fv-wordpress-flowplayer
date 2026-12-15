/**
 * FV Player for Beaver Builder
 *
 * The FV Player module field uses the FV Player Video Custom Fields markup,
 * so the FV Player Editor loads and stores the shortcode on its own.
 * Here we only:
 *
 * - open the FV Player Editor when a new FV Player module is added
 * - refresh the Beaver Builder preview if the player was edited, but the shortcode stays the same
 * - let Beaver Builder know about the changes done in the Text Editor module
 */
document.addEventListener( 'DOMContentLoaded', function () {
	// Note: FLBuilder might not be loaded yet, so we only check for it when we need it
	if ( typeof fv_player_editor_conf === 'undefined' ) {
		return;
	}

	/**
	 * WordPress button styles are scoped to .wp-core-ui which is the body class in wp-admin.
	 * We are on the front-end, so we add it to the FV Player Editor only, not to affect the Beaver Builder UI.
	 */
	jQuery( '#fv-player-editor-modal' ).addClass( 'wp-core-ui' );

	var field_selector = '.fl-builder-settings .fv-player-beaver-builder-field',

		// The FV Player module field which opened the FV Player Editor and its value at that time
		$active_field = false,
		active_field_value = '';

	jQuery( document ).on( 'click', field_selector + ' .fv-player-editor-button', function () {
		$active_field = jQuery( this ).closest( '.fv-player-beaver-builder-field' ).find( '.fv-player-editor-field' );
		active_field_value = $active_field.val();
	} );

	/**
	 * Refresh the Beaver Builder module preview.
	 *
	 * Beaver Builder refreshes it on the field change event, but if an existing player is edited
	 * the shortcode does not change, so we have to do it here.
	 */
	function refreshPreview() {
		try {
			if ( typeof FLBuilder !== 'undefined' && FLBuilder.preview && typeof FLBuilder.preview.preview === 'function' ) {
				FLBuilder.preview.preview();
			}
		} catch ( e ) {
			console.error( 'FV_Player_Beaver_Builder: Preview refresh failed', e );
		}
	}

	var original_on_close = fv_player_editor_conf.on_close;

	fv_player_editor_conf.on_close = function () {
		if ( typeof original_on_close === 'function' ) {
			original_on_close();
		}

		// FV Player module
		if ( $active_field ) {
			var value = $active_field.val();

			if ( value && value === active_field_value ) {
				refreshPreview();
			}

			$active_field = false;
			active_field_value = '';
			return;
		}

		// Text Editor module, it does not notice TinyMCE setContent() otherwise
		if ( typeof tinymce !== 'undefined' && tinymce.activeEditor ) {
			var editor = tinymce.activeEditor,
				element = editor.getElement();

			if ( element && jQuery( element ).closest( '.fl-builder-settings' ).length ) {
				editor.save();
				editor.fire( 'change' );
				jQuery( element ).trigger( 'change' );
			}
		}
	};

	/**
	 * Open the FV Player Editor right away when the settings of a new FV Player module open.
	 */
	function initFields() {
		jQuery( field_selector + ':not([data-fv-player-ready])' ).each( function () {
			var $field = jQuery( this );

			$field.attr( 'data-fv-player-ready', '1' );

			if ( $field.find( '.fv-player-editor-field' ).val() ) {
				return;
			}

			// Let the Beaver Builder settings panel finish opening
			setTimeout( function () {
				if ( $field.is( ':visible' ) && ! jQuery( '#fv-player-editor-modal:visible' ).length ) {
					$field.find( '.add-video .fv-player-editor-button' ).trigger( 'click' );
				}
			}, 300 );
		} );
	}

	setInterval( initFields, 500 );
} );
