/*exported fv_flowplayer_init_media_uploader*/

/**
 * Shared Media Uploader base for FV Player (S3/Coconut, Bunny Stream, etc.).
 *
 * Separates UI mounting, upload job lifecycle, validation, and transport so
 * each storage or encoder integration only needs to supply its transport adapter.
 */
function fv_flowplayer_init_media_uploader( options ) {
  options = options || {};

  var
    $ = jQuery,
    $uploadDiv = $(),
    $uploadButton = $(),
    $uploadInput = $(),
    $cancelButton = $(),
    $progressDiv = $(),
    $progressBar = $(),
    $progressBarNumber = $(),
    $progressBarDiv = $(),
    $overlay = $(),
    $overlayCard = $(),
    $overlayTitle = $(),
    $overlayFolder = $(),
    $overlayItem = $(),
    $overlayItemName = $(),
    $overlayItemSize = $(),
    $overlayProgress = $(),
    $overlayStatus = $(),
    $overlayCancel = $(),
    $overlayClose = $(),
    activeJobCount = 0,
    currentJob = null,
    nextJobId = 1,
    debug_prefix = options.debug_prefix || 'FV Player Media Uploader',
    class_prefix = options.class_prefix || '',
    accept_types = typeof options.accept === 'string'
      ? options.accept
      : '.mp4,.mov,.web,.flv,.avi,.vmw,.avchd,.swf,.mkv,.webm.,mpeg,.mpg',
    wizard_callback = typeof options.wizard_callback === 'function' ? options.wizard_callback : false,
    preflight_check = typeof options.preflight_check === 'function' ? options.preflight_check : false,
    validate_file = typeof options.validate_file === 'function' ? options.validate_file : false,
    create_transport = typeof options.create_transport === 'function' ? options.create_transport : false,
    capture_context = typeof options.capture_context === 'function' ? options.capture_context : false,
    file_select_input_name = options.file_select_input_name || '',
    file_select_input_class = options.file_select_input_class || '',
    upload_start_callback = typeof options.upload_start_callback === 'function' ? options.upload_start_callback : function() {},
    upload_success_message = options.upload_success_message || 'Upload successful',
    upload_success_callback = typeof options.upload_success_callback === 'function' ? options.upload_success_callback : false,
    upload_error_callback = typeof options.upload_error_callback === 'function' ? options.upload_error_callback : function() {};

  function debug_log() {
    var args = [ debug_prefix ].concat( Array.prototype.slice.call( arguments ) );
    console.log.apply( console, args );
  }

  function joinClasses( classes ) {
    return classes.filter( function( cls ) {
      return typeof cls === 'string' && cls.length > 0;
    } ).join( ' ' );
  }

  function prefixClass( suffix ) {
    return class_prefix ? class_prefix + '-' + suffix : '';
  }

  function getReadableFileSizeString( fileSizeInBytes ) {
    var i = -1;
    var byteUnits = [ ' KB', ' MB', ' GB', ' TB', ' PB', ' EB', ' ZB', ' YB' ];
    do {
      fileSizeInBytes = fileSizeInBytes / 1024;
      i++;
    } while ( fileSizeInBytes > 1024 );

    return Math.max( fileSizeInBytes, 0.1 ).toFixed( 1 ) + byteUnits[ i ];
  }

  function formatOverlayTitle() {
    if ( options.upload_title ) {
      return options.upload_title;
    }
    if ( options.upload_button_text ) {
      return String( options.upload_button_text ).replace( /^Upload\b/i, 'Uploading' );
    }
    return 'Uploading video';
  }

  function formatFolderBadge( folder ) {
    if ( ! folder || folder === 'Home/' || folder === 'Home' ) {
      return '';
    }
    return String( folder ).replace( /^Home\//, '' ).replace( /\/+$/, '' );
  }

  function hasOverlay() {
    return ! options.container && $overlay && $overlay.length > 0;
  }

  function setOverlayOpen( open ) {
    if ( ! $overlay || ! $overlay.length ) {
      return;
    }

    var $host = $overlay.parent();

    if ( open ) {
      if ( $host.length ) {
        $host.children().not( $overlay ).each( function() {
          this.inert = true;
          this.setAttribute( 'data-fv-upload-inert', '1' );
        } );
      }
      $overlay.addClass( 'is-open' );
    } else {
      $overlay.removeClass( 'is-open' );
      if ( $host.length ) {
        $host.children( '[data-fv-upload-inert]' ).each( function() {
          this.inert = false;
          this.removeAttribute( 'data-fv-upload-inert' );
        } );
      }
    }
  }

  function openOverlayForJob( job ) {
    if ( ! hasOverlay() ) {
      return;
    }

    var fileName = job.file && job.file.name ? job.file.name : 'File';
    var fileSize = job.file && typeof job.file.size === 'number'
      ? getReadableFileSizeString( job.file.size )
      : '';
    var folderBadge = formatFolderBadge( job.context && job.context.folder );

    $overlayCard.removeClass( 'is-error' );
    $overlayItem.removeClass( 'is-error' );
    $overlayTitle.text( formatOverlayTitle() );

    if ( folderBadge ) {
      $overlayFolder.text( folderBadge ).attr( 'title', folderBadge ).show();
    } else {
      $overlayFolder.text( '' ).removeAttr( 'title' ).hide();
    }

    $overlayItemName.text( fileName ).attr( 'title', fileName );
    $overlayItemSize.text( fileSize );
    $overlayProgress
      .attr( 'aria-label', 'Upload progress for ' + fileName )
      .removeAttr( 'value' )
      .show();
    $overlayStatus.text( 'Preparing upload...' );
    $overlayCancel.show();
    $overlayClose.hide();

    setOverlayOpen( true );

    if ( $overlayCancel[ 0 ] && typeof $overlayCancel[ 0 ].focus === 'function' ) {
      $overlayCancel[ 0 ].focus();
    }
  }

  function showOverlayError( message, isHtml ) {
    if ( ! hasOverlay() ) {
      return;
    }

    $overlayCard.addClass( 'is-error' );
    $overlayItem.addClass( 'is-error' );
    $overlayProgress.hide();

    if ( typeof message !== 'undefined' ) {
      if ( isHtml ) {
        $overlayStatus.html( message );
      } else {
        $overlayStatus.text( message );
      }
    }

    $overlayCancel.hide();
    $overlayClose.show();
    setOverlayOpen( true );

    if ( $overlayClose[ 0 ] && typeof $overlayClose[ 0 ].focus === 'function' ) {
      $overlayClose[ 0 ].focus();
    }
  }

  function closeWarning( e ) {
    ( e || window.event ).returnValue = true; // Gecko + IE
    return true; // Gecko + Webkit, Safari, Chrome etc.
  }

  function markJobActive( job ) {
    if ( job._countedActive ) {
      return;
    }

    job._countedActive = true;
    activeJobCount++;

    if ( activeJobCount === 1 ) {
      window.addEventListener( 'beforeunload', closeWarning );
      if ( window.fv_player_media_browser && typeof window.fv_player_media_browser.set_upload_status === 'function' ) {
        window.fv_player_media_browser.set_upload_status( true );
      }
    }
  }

  function markJobInactive( job ) {
    if ( ! job._countedActive ) {
      return;
    }

    job._countedActive = false;
    activeJobCount = Math.max( 0, activeJobCount - 1 );

    if ( activeJobCount === 0 ) {
      window.removeEventListener( 'beforeunload', closeWarning );
      if ( window.fv_player_media_browser && typeof window.fv_player_media_browser.set_upload_status === 'function' ) {
        window.fv_player_media_browser.set_upload_status( false );
      }
    }
  }

  function setUploadingUiState( isUploading ) {
    if ( isUploading ) {
      $uploadButton.hide();
      $cancelButton.show();
    } else {
      $cancelButton.hide();
      $uploadButton.show();
    }
  }

  function showValidationError( error ) {
    if ( hasOverlay() ) {
      showOverlayError( error, false );
      return;
    }

    if ( options.error_container && options.error_container.length ) {
      options.error_container.html( '<p>' + error + '</p>' ).show();
      options.error_container.one( 'click', function() {
        options.error_container.hide();
      } );
      $progressDiv.text( '' );
    } else {
      $progressDiv.text( error );
    }
  }

  function renderProgress( uploadedSize, totalSize, speed ) {
    var progress = totalSize > 0 ? Math.min( 100, parseInt( uploadedSize / totalSize * 100, 10 ) ) : 0;

    if ( hasOverlay() ) {
      $overlayProgress.attr( 'value', progress ).show();
      var overlayText = 'Uploading... ' + progress + '% · '
        + getReadableFileSizeString( uploadedSize ) + ' / ' + getReadableFileSizeString( totalSize );
      if ( typeof speed === 'number' && ! isNaN( speed ) && speed > 0 ) {
        overlayText += ' (' + getReadableFileSizeString( speed ) + '/s)';
      }
      $overlayStatus.text( overlayText );
      return;
    }

    $progressBar.css( 'width', progress + '%' );
    $progressDiv.text( 'Uploading...' );

    var label = getReadableFileSizeString( uploadedSize ) + ' / ' + getReadableFileSizeString( totalSize );
    if ( typeof speed === 'number' && ! isNaN( speed ) ) {
      label += " <span style='font-size:smaller'>(at " + getReadableFileSizeString( speed ) + 'ps)</span>';
    }

    $progressBarNumber.html( label ).css( { 'margin-left': -$progressBarNumber.width() / 2 } );
  }

  function recreate_file_input( input_name, input_class_name ) {
    var inputName = typeof input_name !== 'undefined' ? input_name : file_select_input_name;
    var inputClassName = typeof input_class_name !== 'undefined' ? input_class_name : file_select_input_class;

    if ( $uploadInput && $uploadInput.length ) {
      $uploadInput.remove();
    }

    var inputClasses = joinClasses( [
      prefixClass( 'file-input' ),
      'fv-player-upload-file-input',
      inputClassName
    ] );

    $uploadButton.after(
      '<input type="file" accept="' + accept_types + '" class="' + inputClasses + '" name="' + inputName + '" />'
    );

    $uploadInput = $uploadDiv.find( inputClassName ? '.' + inputClassName : 'input[type="file"]' );
    $uploadInput.on( 'change', function() {
      var selectedFile = $uploadInput[ 0 ] && $uploadInput[ 0 ].files ? $uploadInput[ 0 ].files[ 0 ] : undefined;
      if ( wizard_callback ) {
        wizard_callback( selectedFile );
      } else {
        upload( selectedFile );
      }
    } );
  }

  function captureDefaultContext( file ) {
    var context = {
      folder: '',
      bucket: '',
      term_id: false
    };

    if ( window.fv_player_media_browser ) {
      if ( typeof window.fv_player_media_browser.get_current_folder === 'function' ) {
        context.folder = window.fv_player_media_browser.get_current_folder();
      }
      if ( typeof window.fv_player_media_browser.get_current_bucket === 'function' ) {
        context.bucket = window.fv_player_media_browser.get_current_bucket();
      }
      if ( typeof window.fv_player_media_browser.get_current_term_id === 'function' ) {
        context.term_id = window.fv_player_media_browser.get_current_term_id();
      }
    }

    if ( capture_context ) {
      var custom = capture_context( file, context );
      if ( custom && typeof custom === 'object' ) {
        $.extend( context, custom );
      }
    }

    return context;
  }

  function createJob( file, context ) {
    var job = {
      id: nextJobId++,
      file: file,
      context: context,
      status: 'queued',
      loaded: 0,
      total: file.size || 0,
      speed: null,
      error: null,
      validator: null,
      transport: null,
      postProcessXhr: null,
      _countedActive: false,
      isFinished: function() {
        return job.status === 'completed' || job.status === 'error' || job.status === 'cancelled';
      },
      cancel: function() {
        if ( job.isFinished() ) {
          return;
        }

        job.status = 'cancelled';

        if ( job.validator && typeof job.validator.cancel === 'function' ) {
          job.validator.cancel();
        }
        job.validator = null;

        if ( job.transport && typeof job.transport.cancel === 'function' ) {
          job.transport.cancel();
        }
        job.transport = null;

        if ( job.postProcessXhr && typeof job.postProcessXhr.abort === 'function' ) {
          job.postProcessXhr.abort();
        }
        job.postProcessXhr = null;

        markJobInactive( job );
      }
    };

    return job;
  }

  function finishSingleJobUi( job ) {
    if ( currentJob === job ) {
      currentJob = null;
      setUploadingUiState( false );
      recreate_file_input( file_select_input_name, file_select_input_class );
    }
  }

  function runJob( job ) {
    currentJob = job;
    markJobActive( job );

    if ( hasOverlay() ) {
      openOverlayForJob( job );
    } else {
      setUploadingUiState( true );
      $progressBar.css( 'width', '0px' );
      $progressBarNumber.text( '' );
      $progressDiv.text( 'Preparing upload...' );
    }

    function handleValidationError( error ) {
      if ( job.isFinished() ) {
        return;
      }

      job.status = 'error';
      job.error = error;
      markJobInactive( job );
      finishSingleJobUi( job );
      showValidationError( error );
      $progressBarDiv.hide();
      upload_error_callback( job );
    }

    function handleUploadError( message ) {
      if ( job.isFinished() ) {
        return;
      }

      job.status = 'error';
      job.error = message || 'Upload failed.';
      markJobInactive( job );
      finishSingleJobUi( job );

      if ( hasOverlay() ) {
        showOverlayError( job.error, false );
      } else {
        $progressDiv.text( job.error );
        $progressBarDiv.hide();
      }

      upload_error_callback( job );
    }

    function handleComplete( data ) {
      if ( job.isFinished() ) {
        return;
      }

      job.status = 'processing';
      if ( hasOverlay() ) {
        $overlayProgress.removeAttr( 'value' ).show();
        $overlayStatus.text( upload_success_message );
      } else {
        $progressDiv.text( upload_success_message );
      }

      var postProcessFailed = false;

      function finalizeComplete() {
        job.postProcessXhr = null;
        if ( job.status === 'cancelled' || job.status === 'error' ) {
          return;
        }

        if ( postProcessFailed ) {
          job.status = 'error';
          markJobInactive( job );
          finishSingleJobUi( job );
          if ( hasOverlay() ) {
            showOverlayError();
          }
          return;
        }

        job.status = 'completed';
        markJobInactive( job );
        finishSingleJobUi( job );
        if ( hasOverlay() ) {
          setOverlayOpen( false );
        }
      }

      var callbackResult;
      if ( upload_success_callback ) {
        callbackResult = upload_success_callback( data, job );
      }

      if ( callbackResult && typeof callbackResult.abort === 'function' ) {
        job.postProcessXhr = callbackResult;
      }

      if ( callbackResult && typeof callbackResult.done === 'function' && typeof callbackResult.fail === 'function' ) {
        callbackResult
          .done( function( resp ) {
            if ( resp && resp.error ) {
              postProcessFailed = true;
            }
          } )
          .fail( function() {
            postProcessFailed = true;
          } );
      }

      if ( callbackResult && typeof callbackResult.always === 'function' ) {
        callbackResult.always( finalizeComplete );
      } else if ( callbackResult && typeof callbackResult.then === 'function' ) {
        callbackResult.then(
          function( resp ) {
            if ( resp && resp.error ) {
              postProcessFailed = true;
            }
            finalizeComplete();
          },
          function() {
            postProcessFailed = true;
            finalizeComplete();
          }
        );
      } else {
        finalizeComplete();
      }
    }

    function startTransport() {
      if ( job.isFinished() ) {
        return;
      }

      job.status = 'preparing';
      if ( hasOverlay() ) {
        $overlayProgress.removeAttr( 'value' ).show();
        $overlayStatus.text( 'Preparing upload...' );
      }

      upload_start_callback( job );

      if ( ! create_transport ) {
        handleUploadError( 'Upload failed: no upload transport configured.' );
        return;
      }

      job.transport = create_transport( job, {
        onPrepareCompleted: function() {
          if ( job.isFinished() ) {
            return;
          }
          job.status = 'uploading';
          if ( hasOverlay() ) {
            $overlayProgress.attr( 'value', 0 ).show();
            $overlayStatus.text( 'Uploading...' );
          } else {
            $progressDiv.text( 'Uploading...' );
            $progressBarDiv.show();
          }
        },
        onProgress: function( uploadedSize, totalSize, speed ) {
          if ( job.isFinished() ) {
            return;
          }
          job.loaded = uploadedSize;
          job.total = totalSize;
          if ( typeof speed === 'number' ) {
            job.speed = speed;
          }
          renderProgress( uploadedSize, totalSize, speed );
        },
        onComplete: handleComplete,
        onError: handleUploadError,
        onValidationError: handleValidationError
      } );

      if ( job.transport && typeof job.transport.start === 'function' ) {
        job.transport.start();
      }
    }

    if ( validate_file ) {
      job.status = 'validating';
      if ( hasOverlay() ) {
        $overlayStatus.text( 'Checking file...' );
      }
      job.validator = validate_file( job, {
        onSuccess: startTransport,
        onError: handleValidationError
      } ) || null;
    } else {
      startTransport();
    }
  }

  function upload( file ) {
    if ( ! file || typeof file === 'undefined' ) {
      return null;
    }

    if ( currentJob && ! currentJob.isFinished() ) {
      return null;
    }

    if ( preflight_check && preflight_check( file ) === false ) {
      return null;
    }

    var job = createJob( file, captureDefaultContext( file ) );
    runJob( job );
    return job;
  }

  function resolveModalFrame( frame ) {
    if ( frame && frame.$el && frame.$el.length ) {
      return frame.$el;
    }
    if ( window.fv_player_media_browser && typeof window.fv_player_media_browser.get_frame_el === 'function' ) {
      return window.fv_player_media_browser.get_frame_el();
    }
    return $();
  }

  function resolveModalToolbarContainer( frame ) {
    var $frame = resolveModalFrame( frame );
    var $container = $frame.length ? $frame.find( '.media-frame-toolbar .media-toolbar-secondary' ) : $();
    if ( ! $container.length ) {
      $container = $( '.media-modal .media-frame-toolbar .media-toolbar-secondary' );
    }

    return $container;
  }

  function resolveOverlayHost( frame ) {
    var $frame = resolveModalFrame( frame );
    if ( $frame.length ) {
      if ( $frame.hasClass( 'media-frame' ) ) {
        return $frame;
      }
      var $mediaFrame = $frame.find( '.media-frame' ).first();
      if ( $mediaFrame.length ) {
        return $mediaFrame;
      }
    }

    return $( '.media-modal .media-frame' ).first();
  }

  function bindElements( $targetDiv, $targetOverlay ) {
    $uploadDiv = $targetDiv;
    $uploadButton = $targetDiv.find( '.fv-player-upload-buttons > button:not(.fv-player-upload-cancel-btn)' ).first();
    $cancelButton = $targetDiv.find( '.fv-player-upload-cancel-btn' ).first();
    $uploadInput = $targetDiv.find( file_select_input_class ? '.' + file_select_input_class : 'input[type="file"]' );
    $progressDiv = $targetDiv.find( '.fv-player-upload-progress' );
    $progressBarDiv = $targetDiv.find( '.fv-player-upload-progress-enclosure' );
    $progressBar = $targetDiv.find( '.fv-player-upload-progress-bar' );
    $progressBarNumber = $targetDiv.find( '.fv-player-upload-progress-number' );

    if ( $targetOverlay && $targetOverlay.length ) {
      $overlay = $targetOverlay;
      $overlayCard = $targetOverlay.find( '.fv-player-upload-overlay-card' );
      $overlayTitle = $targetOverlay.find( '.fv-player-upload-overlay-title' );
      $overlayFolder = $targetOverlay.find( '.fv-player-upload-overlay-folder' );
      $overlayItem = $targetOverlay.find( '.fv-player-upload-overlay-item' );
      $overlayItemName = $targetOverlay.find( '.fv-player-upload-overlay-item-name' );
      $overlayItemSize = $targetOverlay.find( '.fv-player-upload-overlay-item-size' );
      $overlayProgress = $targetOverlay.find( '.fv-player-upload-overlay-progress' );
      $overlayStatus = $targetOverlay.find( '.fv-player-upload-overlay-status' );
      $overlayCancel = $targetOverlay.find( '.fv-player-upload-overlay-cancel' );
      $overlayClose = $targetOverlay.find( '.fv-player-upload-overlay-close' );
    }
  }

  function cancelCurrentUpload( forceResetUi ) {
    var job = currentJob;
    if ( job && ! job.isFinished() ) {
      job.cancel();
      finishSingleJobUi( job );
      setOverlayOpen( false );
      $progressDiv.html( 'Upload cancelled.' );
      $progressBarDiv.hide();
      upload_error_callback( job );
    } else if ( forceResetUi ) {
      setUploadingUiState( false );
      recreate_file_input( file_select_input_name, file_select_input_class );
      setOverlayOpen( false );
      $progressDiv.html( 'Upload cancelled.' );
      $progressBarDiv.hide();
      upload_error_callback( null );
    }
  }

  function handleModalCloseCancel() {
    cancelCurrentUpload( false );
  }

  function registerCancelHandler() {
    if ( window.fv_player_media_browser && typeof window.fv_player_media_browser.register_upload_cancel_handler === 'function' ) {
      window.fv_player_media_browser.register_upload_cancel_handler( handleModalCloseCancel );
    }
  }

  function initOverlayElement( $host ) {
    if ( options.container || ! $host || ! $host.length ) {
      return $();
    }

    var selector = options.tab_id
      ? '.fv-player-upload-overlay[data-tab-id="' + options.tab_id + '"]'
      : '.fv-player-upload-overlay';
    var $existing = $host.children( selector );
    if ( $existing.length ) {
      return $existing.first();
    }

    var cancelText = options.cancel_button_text || 'Cancel Upload';
    var $panel = $(
      '<div class="fv-player-upload-overlay" role="region" aria-label="Upload progress">'
      + '<div class="fv-player-upload-overlay-card">'
      + '<div class="fv-player-upload-overlay-header">'
      + '<h2 class="fv-player-upload-overlay-title"></h2>'
      + '<span class="fv-player-upload-overlay-folder" style="display: none"></span>'
      + '</div>'
      + '<div class="fv-player-upload-overlay-items">'
      + '<div class="fv-player-upload-overlay-item">'
      + '<div class="fv-player-upload-overlay-item-row">'
      + '<span class="fv-player-upload-overlay-item-name"></span>'
      + '<span class="fv-player-upload-overlay-item-size"></span>'
      + '</div>'
      + '<progress class="fv-player-upload-progress-native fv-player-upload-overlay-progress" max="100"></progress>'
      + '<div class="fv-player-upload-overlay-status" role="status" aria-live="polite"></div>'
      + '</div>'
      + '</div>'
      + '<div class="fv-player-upload-overlay-actions">'
      + '<button type="button" class="button button-secondary button-large fv-player-upload-overlay-cancel">' + cancelText + '</button>'
      + '<button type="button" class="button button-primary button-large fv-player-upload-overlay-close" style="display: none">Close</button>'
      + '</div>'
      + '</div>'
      + '</div>'
    );

    if ( options.tab_id ) {
      $panel.attr( 'data-tab-id', options.tab_id );
    }

    $panel.find( '.fv-player-upload-overlay-cancel' ).on( 'click', function() {
      cancelCurrentUpload( true );
    } );

    $panel.find( '.fv-player-upload-overlay-close' ).on( 'click', function() {
      setOverlayOpen( false );
    } );

    $host.append( $panel );
    return $panel;
  }

  function initUploaderElements( $targetDiv, $overlayHost ) {
    var $targetOverlay = initOverlayElement( $overlayHost );

    if ( $targetDiv.data( 'fvUploaderInitialized' ) ) {
      bindElements( $targetDiv, $targetOverlay );
      return;
    }
    $targetDiv.data( 'fvUploaderInitialized', true );

    var
      upload_button_class = options.upload_button_class || '',
      upload_button_text = options.upload_button_text || 'Upload',
      cancel_button_class = options.cancel_button_class || '',
      cancel_button_text = options.cancel_button_text || 'Cancel Upload',
      upload_progress_class = options.upload_progress_class || '',
      upload_progress_bar_enclosure_class = options.upload_progress_bar_enclosure_class || '',
      upload_progress_bar_class = options.upload_progress_bar_class || '',
      upload_progress_bar_number_class = options.upload_progress_bar_number_class || '';

    var buttonsWrapClasses = joinClasses( [ prefixClass( 'buttons' ), 'fv-player-upload-buttons' ] );
    var cancelBtnClasses = joinClasses( [
      'button media-button button-primary button-large',
      prefixClass( 'cancel-btn' ),
      'fv-player-upload-cancel-btn',
      cancel_button_class
    ] );
    var progressWrapClasses = joinClasses( [ prefixClass( 'wrap' ), 'fv-player-upload-wrap' ] );
    var progressTextClasses = joinClasses( [ prefixClass( 'progress' ), 'fv-player-upload-progress', upload_progress_class ] );
    var progressEnclosureClasses = joinClasses( [ prefixClass( 'progress-enclosure' ), 'fv-player-upload-progress-enclosure', upload_progress_bar_enclosure_class ] );
    var progressBarClasses = joinClasses( [ prefixClass( 'progress-bar' ), 'fv-player-upload-progress-bar', upload_progress_bar_class ] );
    var progressNumberClasses = joinClasses( [ prefixClass( 'progress-number' ), 'fv-player-upload-progress-number', upload_progress_bar_number_class ] );

    $uploadButton = $( '<button type="button" class="button media-button button-primary button-large ' + upload_button_class + '">' + upload_button_text + '</button>' );
    $cancelButton = $( '<button type="button" class="' + cancelBtnClasses + '">' + cancel_button_text + '</button>' );

    var $buttons = $( '<div class="' + buttonsWrapClasses + '"></div>' );
    $buttons.append( $uploadButton );
    $buttons.append( $cancelButton );

    if ( options.upload_button_extra_html ) {
      $buttons.append( options.upload_button_extra_html );
    }

    $targetDiv.append( $buttons );

    var upload_interface = '<div class="' + progressWrapClasses + '">'
      + '<div class="' + progressEnclosureClasses + '">'
      + '<div class="' + progressBarClasses + '"></div>'
      + '<div class="' + progressNumberClasses + '"></div>'
      + '</div>'
      + '<div class="' + progressTextClasses + '"></div>'
      + '</div>';

    $targetDiv.append( upload_interface );

    bindElements( $targetDiv, $targetOverlay );

    $progressBar.css( 'width', '0px' );
    $progressBarNumber.text( '' );

    recreate_file_input( file_select_input_name, file_select_input_class );

    $uploadButton.on( 'click', function() {
      $uploadInput.trigger( 'click' );
    } );

    $cancelButton.on( 'click', function() {
      cancelCurrentUpload( true );
    } );
  }

  // Are we loading into a custom element?
  if ( options.container ) {
    debug_log( 'Loading into custom element', options.container );

    if ( ! $uploadDiv || ! $uploadDiv.length ) {
      $uploadDiv = $( '<div class="fv-player-upload_buttons"></div>' );
      if ( options.wrap_id ) {
        $uploadDiv.attr( 'id', options.wrap_id );
      }
      options.container.append( $uploadDiv );
    }

    initUploaderElements( $uploadDiv, $() );

  // Otherwise load for WordPress Media Library modal.
  } else {
    debug_log( 'Loading into WordPress Media Library modal' );

    registerCancelHandler();

    $( document ).on( 'mediaBrowserOpen', function( event, frame ) {
      debug_log( 'Media Browser Open' );

      registerCancelHandler();

      var $container = resolveModalToolbarContainer( frame );
      if ( ! $container.length ) {
        return;
      }

      var selector = '.fv-player-upload_buttons[data-tab-id="' + options.tab_id + '"]';
      var $existing = $container.children( selector );

      if ( $existing.length ) {
        $uploadDiv = $existing.first();
      } else {
        $uploadDiv = $( '<div class="fv-player-upload_buttons" style="display: none"></div>' )
          .attr( 'data-tab-id', options.tab_id );
        if ( options.wrap_id ) {
          $uploadDiv.attr( 'id', options.wrap_id );
        }
        $container.append( $uploadDiv );
      }

      initUploaderElements( $uploadDiv, resolveOverlayHost( frame ) );
    } );

    if ( options.handle_drop && options.tab_id ) {
      $( document ).on( 'media_browser_drop_event', function( e, tab_id, files ) {
        if ( tab_id === options.tab_id && files && files.length ) {
          upload( files[ 0 ] );
        }
      } );
    }
  }

  return {
    update_progress_bar_text: function( txt ) {
      $progressDiv.html( txt );
      if ( hasOverlay() && $overlay.hasClass( 'is-open' ) ) {
        $overlayStatus.html( txt );
      }
    },
    hide_progress_bar: function() {
      if ( ! hasOverlay() ) {
        $progressBarDiv.hide();
      }
    },
    upload: upload,
    recreate_file_input: recreate_file_input
  };
}
