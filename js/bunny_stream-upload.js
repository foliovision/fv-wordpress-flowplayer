/*global fv_flowplayer_init_media_uploader, fv_flowplayer_browser_assets_loaders*/

jQuery( function( $ ) {
  var tab_id = 'fv_player_bunny_stream_browser_media_tab';

  /**
   * Base64 encoding for the TUS Upload-Metadata header values, they can have UTF-8 characters.
   */
  function tus_metadata_value( value ) {
    var bytes = new TextEncoder().encode( String( value ) ),
      binary = '';

    for ( var i = 0; i < bytes.length; i++ ) {
      binary += String.fromCharCode( bytes[ i ] );
    }

    return btoa( binary );
  }

  /**
   * Upload the file to Bunny Stream using the TUS resumable upload endpoint.
   *
   * The server creates the video and gives us a signature which only allows uploading into that video
   * and only for a limited time, so the Bunny Stream API key never gets to the browser.
   *
   * @see https://bunny.net/docs/stream/tus-resumable-uploads
   */
  function createBunnyStreamTransport( job, callbacks ) {
    var file = job.file;
    var activeXhr = null;
    var cancelled = false;

    function abortActive() {
      if ( activeXhr && typeof activeXhr.abort === 'function' ) {
        activeXhr.abort();
      }
      activeXhr = null;
    }

    function uploadFailed( jqXHR, textStatus, errorThrown ) {
      activeXhr = null;
      if ( cancelled ) {
        return;
      }

      console.log( jqXHR, textStatus, errorThrown );
      callbacks.onError( 'Upload failed with server error' + ( jqXHR && jqXHR.status ? ': ' + jqXHR.status : '.' ) );
    }

    function startTusUpload( tus, title ) {
      if ( cancelled ) {
        return;
      }

      callbacks.onPrepareCompleted();

      var auth_headers = {
        'AuthorizationSignature': tus.signature,
        'AuthorizationExpire': tus.expire,
        'VideoId': tus.video_id,
        'LibraryId': tus.library_id,
        'Tus-Resumable': '1.0.0'
      };

      // 1. Create the upload, Bunny Stream gives us its URL in the Location header
      activeXhr = $.ajax( {
        url: tus.endpoint,
        method: 'POST',
        headers: $.extend( {}, auth_headers, {
          'Upload-Length': file.size,
          'Upload-Metadata': 'filetype ' + tus_metadata_value( file.type || 'application/octet-stream' ) + ',title ' + tus_metadata_value( title || file.name )
        } )
      } )
        .fail( uploadFailed )
        .done( function( response, textStatus, jqXHR ) {
          if ( cancelled ) {
            return;
          }

          var location = jqXHR.getResponseHeader( 'Location' );
          if ( ! location ) {
            uploadFailed( jqXHR, 'error', 'Missing Location header in the TUS upload creation response' );
            return;
          }

          // 2. Upload the file, the Location is relative, like /tusupload/{id}
          activeXhr = $.ajax( {
            url: new URL( location, tus.endpoint ).href,
            method: 'PATCH',
            headers: $.extend( {}, auth_headers, {
              'Upload-Offset': 0
            } ),
            data: file,
            contentType: 'application/offset+octet-stream',
            processData: false,
            xhr: function() {
              var myXhr = $.ajaxSettings.xhr();
              if ( myXhr.upload ) {
                // For handling the progress of the upload
                myXhr.upload.addEventListener( 'progress', function( e ) {
                  if ( e.lengthComputable ) {
                    callbacks.onProgress( e.loaded, e.total );
                  }
                }, false );
              }

              return myXhr;
            }
          } )
            .fail( uploadFailed )
            .done( function( patchResponse, patchStatus, patchJqXHR ) {
              activeXhr = null;
              if ( cancelled ) {
                return;
              }

              if ( parseInt( patchJqXHR.getResponseHeader( 'Upload-Offset' ), 10 ) === file.size ) {
                // everything worked out fine, file is uploaded
                callbacks.onComplete( patchResponse );
              } else {
                console.log( patchJqXHR );
                callbacks.onError( 'Upload failed with server error: incomplete upload.' );
              }
            } );
        } );
    }

    return {
      start: function() {
        var collectionName = job.context && typeof job.context.folder === 'string'
          ? job.context.folder
          : ( window.fv_player_media_browser ? fv_player_media_browser.get_current_folder() : '' );

        // create the file info on server and ready it for upload
        activeXhr = $.post( ajaxurl, {
          action: 'fv_player_bunny_stream_submit',
          nonce: fv_player_bunny_stream_upload_settings.job_submit_nonce,
          source: file.name,
          target: file.name,
          collection_name: collectionName,
          no_source_verify: 1,
          ignore_duplicates: 1
        } ).done( function( data ) {
          activeXhr = null;
          if ( cancelled ) {
            return;
          }

          // check that we have the correct output
          if ( data.result && ! data.error && data.result.status != 'error' && data.result.tus ) {
            startTusUpload( data.result.tus, data.result.result.title );
          } else {
            var reason = data.error
              ? data.error
              : ( data.result && data.result.result && data.result.result.exception ? data.result.result.exception : 'missing upload authorization' );
            console.log( reason );
            callbacks.onError( 'Upload failed with server error: ' + reason );
          }
        } ).fail( function( jqXHR, textStatus, errorThrown ) {
          activeXhr = null;
          if ( cancelled ) {
            return;
          }

          console.log( jqXHR, textStatus, errorThrown );
          callbacks.onError( 'Upload failed with server error: ' + textStatus );
        } );
      },
      cancel: function() {
        cancelled = true;
        abortActive();
      }
    };
  }

  fv_flowplayer_init_media_uploader( {
    debug_prefix: 'FV Player Bunny Stream Uploader',
    class_prefix: 'fv-player-bunny_stream-upload',
    wrap_id: 'fv-player-bunny_stream-browser-upload-wrap',
    tab_id: tab_id,
    handle_drop: true,
    file_select_input_name: 'fv-player-bunny_stream-upload-file-select',
    file_select_input_class: 'fv-player-bunny_stream-upload-file-select',
    upload_success_message: 'Upload successful',
    upload_button_class: 'fv-player-bunny_stream-browser-upload',
    upload_button_text: ( window.fv_player_bunny_stream_upload_settings && fv_player_bunny_stream_upload_settings.upload_button_text ) || 'Upload to Bunny Stream',
    cancel_button_class: 'fv-player-bunny_stream-browser-upload-cancel',
    upload_progress_class: 'fv-player-bunny_stream-browser-upload-progress',
    upload_progress_bar_enclosure_class: 'fv-player-bunny_stream-progress',
    upload_progress_bar_class: 'fv-player-bunny_stream-progress-bar',
    upload_progress_bar_number_class: 'fv-player-bunny_stream-progress-number',
    create_transport: createBunnyStreamTransport,
    upload_success_callback: function() {
      if ( window.fv_player_media_browser && window.fv_flowplayer_browser_assets_loaders ) {
        var activeTabId = fv_player_media_browser.get_active_tab().attr( 'id' );
        if ( activeTabId === tab_id && typeof fv_flowplayer_browser_assets_loaders[ activeTabId ] === 'function' ) {
          fv_flowplayer_browser_assets_loaders[ activeTabId ]( fv_player_media_browser.get_current_bucket(), fv_player_media_browser.get_current_folder() );
        }
      }
    }
  } );
} );
