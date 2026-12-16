/*exported fv_flowplayer_init_media_uploader*/

/**
 * Shared Media Uploader base for FV Player (S3/Coconut, Bunny Stream, etc.).
 *
 * Separates UI mounting, upload queue & job lifecycle, validation, and transport so
 * each storage or encoder integration only needs to supply its transport adapter.
 */
function fv_flowplayer_init_media_uploader( options ) {
  options = options || {};

  var
    $ = jQuery,
    $uploadDiv = $(),
    $uploadButton = $(),
    $uploadInput = $(),
    $overlay = $(),
    $overlayCard = $(),
    $overlayTitle = $(),
    $overlayFolder = $(),
    $overlayItems = $(),
    $overlayCancel = $(),
    $overlayClose = $(),
    jobs = [],
    activeUploadJob = null,
    activeJobCount = 0,
    validationsInFlight = 0,
    max_concurrent_validations = parseInt( options.max_concurrent_validations, 10 ) || 2,
    max_queue_size = parseInt( options.max_queue_size, 10 ) || 20,
    uploadLockState = '', // '', 'pending' or 'held'
    releaseUploadLock = null,
    currentJob = null,
    nextJobId = 1,
    isMultiple = typeof options.multiple === 'boolean'
      ? options.multiple
      : ! options.wizard_callback,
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

  function formatOverlayBaseTitle() {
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

  function hasAnyActiveJobs() {
    for ( var i = 0; i < jobs.length; i++ ) {
      if ( ! jobs[ i ].isFinished() ) {
        return true;
      }
    }
    return false;
  }

  function setOverlayOpen( open ) {
    if ( ! $overlay.length ) {
      return;
    }

    var $host = $overlay.parent();

    if ( open ) {
      $host.children().not( $overlay ).each( function() {
        this.inert = true;
        this.setAttribute( 'data-fv-upload-inert', '1' );
      } );
      $overlay.addClass( 'is-open' );
    } else {
      $overlay.removeClass( 'is-open' );
      $overlayCard.removeClass( 'is-dragover' );
      $host.children( '[data-fv-upload-inert]' ).each( function() {
        this.inert = false;
        this.removeAttribute( 'data-fv-upload-inert' );
      } );
    }
  }

  function computeBatchStats() {
    var stats = {
      totalCount: 0,
      activeCount: 0,
      completedCount: 0,
      errorCount: 0,
      skippedCount: 0,
      transferredCount: 0
    };

    for ( var i = 0; i < jobs.length; i++ ) {
      var status = jobs[ i ].status;
      if ( status === 'cancelled' ) {
        continue;
      }

      stats.totalCount++;
      if ( status === 'error' ) {
        stats.errorCount++;
      } else if ( status === 'completed' ) {
        stats.completedCount++;
      } else {
        stats.activeCount++;
      }

      // Done with the file transfer, even if it failed or is still being processed
      if ( status === 'error' || status === 'completed' || status === 'processing' ) {
        stats.transferredCount++;
      }

      // Failed before its transfer started, like on the file check
      if ( status === 'error' && ! jobs[ i ]._transferStarted ) {
        stats.skippedCount++;
      }
    }

    return stats;
  }

  function getJobPercent( job ) {
    return job.total > 0 ? Math.min( 100, parseInt( job.loaded / job.total * 100, 10 ) ) : 0;
  }

  function getJobStatusText( job ) {
    if ( job.status === 'queued' ) {
      return 'Queued';
    }
    if ( job.status === 'validating' ) {
      return 'Checking file...';
    }
    if ( job.status === 'ready' ) {
      return 'File checked, waiting to upload';
    }
    if ( job.status === 'preparing' ) {
      return 'Preparing upload...';
    }
    if ( job.status === 'uploading' ) {
      var text = 'Uploading... ' + getJobPercent( job ) + '% · '
        + getReadableFileSizeString( job.loaded ) + ' / ' + getReadableFileSizeString( job.total );
      if ( typeof job.speed === 'number' && ! isNaN( job.speed ) && job.speed > 0 ) {
        text += ' (' + getReadableFileSizeString( job.speed ) + '/s)';
      }
      return text;
    }
    if ( job.status === 'processing' ) {
      return job.statusMessage || upload_success_message;
    }
    if ( job.status === 'completed' ) {
      return job.statusMessage || 'Uploaded';
    }
    if ( job.status === 'cancelled' ) {
      return 'Cancelled';
    }
    if ( job.status === 'error' ) {
      return job.error || 'Upload failed.';
    }

    return job.statusMessage || '';
  }

  function updateOverlayHeader( stats ) {
    var baseTitle = formatOverlayBaseTitle();
    var isBatch = jobs.length > 1;
    var titleText = baseTitle;

    if ( stats.activeCount > 0 ) {
      if ( isBatch ) {
        // Files which failed the check before uploading are not counted
        var uploadCount = stats.totalCount - stats.skippedCount;
        var currentNumber = Math.min( stats.transferredCount - stats.skippedCount + 1, uploadCount );
        titleText = baseTitle + ' (' + currentNumber + ' of ' + uploadCount + ')';
      }
      if ( stats.errorCount > 0 ) {
        titleText += ', ' + stats.errorCount + ' failed';
      }
    } else if ( stats.errorCount > 0 ) {
      if ( stats.completedCount > 0 ) {
        titleText = stats.completedCount + ' of ' + stats.totalCount + ' uploaded, ' + stats.errorCount + ' failed';
      } else {
        titleText = stats.errorCount === 1 ? 'Upload failed' : stats.errorCount + ' uploads failed';
      }
    }

    $overlayTitle.text( titleText );

    var firstFolder = jobs.length && jobs[ 0 ].context ? formatFolderBadge( jobs[ 0 ].context.folder ) : '';
    if ( firstFolder ) {
      $overlayFolder.text( firstFolder ).attr( 'title', firstFolder ).show();
    } else {
      $overlayFolder.text( '' ).removeAttr( 'title' ).hide();
    }
  }

  function renderOverlayItem( job, showItemCancel ) {
    var fileName = job.file && job.file.name ? job.file.name : 'File';
    var fileSize = job.file && typeof job.file.size === 'number'
      ? getReadableFileSizeString( job.file.size )
      : '';

    var $item = $( '<div class="fv-player-upload-overlay-item"></div>' )
      .attr( 'data-job-id', job.id )
      .addClass( 'is-' + job.status );

    var $row = $( '<div class="fv-player-upload-overlay-item-row"></div>' );
    var $name = $( '<span class="fv-player-upload-overlay-item-name"></span>' )
      .text( fileName )
      .attr( 'title', fileName );
    var $meta = $( '<div class="fv-player-upload-overlay-item-meta"></div>' );
    var $size = $( '<span class="fv-player-upload-overlay-item-size"></span>' ).text( fileSize );
    $meta.append( $size );

    if ( showItemCancel && ! job.isFinished() && job.status !== 'processing' ) {
      var $itemCancel = $( '<button type="button" class="fv-player-upload-overlay-item-cancel"></button>' )
        .attr( 'aria-label', 'Cancel upload for ' + fileName )
        .attr( 'title', 'Cancel' )
        .html( '&times;' )
        .on( 'click', function() {
          cancelJob( job );
        } );
      $meta.append( $itemCancel );
    }

    $row.append( $name, $meta );
    $item.append( $row );

    if ( job.status === 'validating' || job.status === 'preparing' || job.status === 'uploading' || job.status === 'processing' ) {
      var $progress = $( '<progress class="fv-player-upload-progress-native fv-player-upload-overlay-progress" max="100"></progress>' )
        .attr( 'aria-label', 'Upload progress for ' + fileName );

      if ( job.status === 'uploading' ) {
        $progress.attr( 'value', getJobPercent( job ) );
      }

      $item.append( $progress );
    }

    var $status = $( '<div class="fv-player-upload-overlay-status" role="status" aria-live="polite"></div>' );
    if ( job.status === 'error' && job.errorHtml ) {
      $status.html( job.errorHtml );
    } else if ( job.statusHtml ) {
      $status.html( job.statusHtml );
    } else {
      $status.text( getJobStatusText( job ) );
    }
    $item.append( $status );

    return $item;
  }

  function renderOverlay() {
    if ( ! jobs.length ) {
      setOverlayOpen( false );
      return;
    }

    var stats = computeBatchStats();
    var isBatch = jobs.length > 1;
    var hasErrors = stats.errorCount > 0;
    var wasOpen = $overlay.hasClass( 'is-open' );

    $overlayCard.toggleClass( 'is-error', stats.activeCount === 0 && hasErrors );

    updateOverlayHeader( stats );

    $overlayItems.empty();
    for ( var i = 0; i < jobs.length; i++ ) {
      $overlayItems.append( renderOverlayItem( jobs[ i ], isBatch ) );
    }

    if ( stats.activeCount > 0 ) {
      var cancelLabel = isBatch ? 'Cancel All' : ( options.cancel_button_text || 'Cancel Upload' );
      $overlayCancel.text( cancelLabel ).show();
      $overlayClose.hide();
      setOverlayOpen( true );
      if ( ! wasOpen ) {
        $overlayCancel.trigger( 'focus' );
      }
    } else if ( hasErrors ) {
      $overlayCancel.hide();
      $overlayClose.show();
      setOverlayOpen( true );
      $overlayClose.trigger( 'focus' );
    } else {
      // All jobs completed cleanly or were cancelled
      jobs = [];
      setOverlayOpen( false );
    }
  }

  function updateOverlayJobProgress( job ) {
    var $item = $overlayItems.find( '.fv-player-upload-overlay-item[data-job-id="' + job.id + '"]' );
    if ( ! $item.length ) {
      renderOverlay();
      return;
    }

    $item.find( '.fv-player-upload-overlay-progress' ).attr( 'value', getJobPercent( job ) ).show();
    $item.find( '.fv-player-upload-overlay-status' ).text( getJobStatusText( job ) );
  }

  function scrollActiveItemIntoView( job ) {
    if ( jobs.length <= 1 ) {
      return;
    }

    var $item = $overlayItems.find( '.fv-player-upload-overlay-item[data-job-id="' + job.id + '"]' );
    if ( $item[ 0 ] && typeof $item[ 0 ].scrollIntoView === 'function' ) {
      $item[ 0 ].scrollIntoView( { block: 'nearest' } );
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
      maybeReleaseUploadLock();
    }
  }

  /**
   * Only one browser tab can upload at a time, we hold the lock while any upload is unfinished.
   * The browser releases the lock if the tab is closed or crashes.
   * navigator.locks is only available with HTTPS, without it the upload is allowed.
   *
   * @param {function} onAcquired Called once the lock is held
   */
  function acquireUploadLock( onAcquired ) {
    if ( uploadLockState === 'held' || ! window.navigator.locks ) {
      onAcquired();
      return;
    }

    // Already waiting for the lock answer, which only takes a moment
    if ( uploadLockState === 'pending' ) {
      return;
    }

    uploadLockState = 'pending';

    window.navigator.locks.request( 'fv-player-upload', { ifAvailable: true }, function( lock ) {
      if ( ! lock ) {
        uploadLockState = '';
        alert( 'Videos are already being uploaded, possibly in another browser tab. Please wait until that upload finishes.' );
        return;
      }

      uploadLockState = 'held';
      var held = new Promise( function( resolve ) {
        releaseUploadLock = resolve;
      } );

      onAcquired();

      // Nothing was queued
      maybeReleaseUploadLock();

      return held;

    } ).catch( function( e ) {
      // The lock is not available in this context, allow the upload
      if ( uploadLockState === 'pending' ) {
        uploadLockState = '';
        onAcquired();
        return;
      }

      // Error thrown while queueing the files, the browser released the lock
      uploadLockState = '';
      releaseUploadLock = null;
      console.error( debug_prefix, e );
    } );
  }

  function maybeReleaseUploadLock() {
    if ( uploadLockState === 'held' && activeJobCount === 0 ) {
      uploadLockState = '';
      releaseUploadLock();
      releaseUploadLock = null;
    }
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
      '<input type="file"' + ( isMultiple ? ' multiple' : '' ) + ' accept="' + accept_types + '" class="' + inputClasses + '" name="' + inputName + '" />'
    );

    $uploadInput = $uploadDiv.find( inputClassName ? '.' + inputClassName : 'input[type="file"]' );
    $uploadInput.on( 'change', function() {
      var fileList = $uploadInput[ 0 ] && $uploadInput[ 0 ].files ? $uploadInput[ 0 ].files : null;
      if ( ! fileList || ! fileList.length ) {
        return;
      }

      if ( wizard_callback ) {
        wizard_callback( fileList[ 0 ] );
      } else if ( isMultiple ) {
        var selectedFiles = Array.prototype.slice.call( fileList );
        recreate_file_input( file_select_input_name, file_select_input_class );
        upload( selectedFiles );
      } else {
        upload( fileList[ 0 ] );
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
      statusMessage: '',
      statusHtml: null,
      loaded: 0,
      total: file.size || 0,
      speed: null,
      error: null,
      errorHtml: null,
      validator: null,
      validation: null,
      transport: null,
      _countedActive: false,
      _validating: false,
      _transferStarted: false,
      isFinished: function() {
        return job.status === 'completed' || job.status === 'error' || job.status === 'cancelled';
      },
      setStatus: function( message ) {
        job.statusMessage = message || '';
        job.statusHtml = null;
        syncJobUi( job, 'status' );
      },
      fail: function( message ) {
        failJob( job, message, false );
      },
      failHtml: function( html ) {
        failJob( job, html, true );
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
        releaseValidationSlot( job );

        if ( job.transport && typeof job.transport.cancel === 'function' ) {
          job.transport.cancel();
        }
        job.transport = null;

        // Post-processing after the upload (like the encoding job submission) is not aborted on purpose:
        // the file is already uploaded, so let it finish, finalizeComplete() ignores the result
        markJobInactive( job );
      }
    };

    return job;
  }

  function finishSingleJobUi( job ) {
    if ( currentJob === job ) {
      currentJob = null;
      recreate_file_input( file_select_input_name, file_select_input_class );
    }
  }

  function syncJobUi( job, event ) {
    if ( event === 'status' && job.status === 'completed' ) {
      return;
    }

    if ( event === 'error' || event === 'cancelled' || event === 'finished' ) {
      finishSingleJobUi( job );
    }

    renderOverlay();

    if ( event === 'start' ) {
      scrollActiveItemIntoView( job );
    }
  }

  function failJob( job, message, isHtml ) {
    if ( job.isFinished() ) {
      return;
    }

    job.status = 'error';
    job.error = isHtml ? '' : ( message || 'Upload failed.' );
    job.errorHtml = isHtml ? ( message || 'Upload failed.' ) : null;
    markJobInactive( job );
    releaseValidationSlot( job );
    if ( activeUploadJob === job ) {
      activeUploadJob = null;
    }
    processValidationQueue();
    syncJobUi( job, 'error' );
  }

  function cancelJob( job ) {
    if ( ! job || job.isFinished() ) {
      return;
    }

    var wasActiveUpload = ( activeUploadJob === job );
    job.cancel();

    if ( wasActiveUpload ) {
      activeUploadJob = null;
    }

    if ( job._transferStarted ) {
      upload_error_callback( job );
    }

    processValidationQueue();
    syncJobUi( job, 'cancelled' );
  }

  function cancelAllUploads() {
    var activeJobs = jobs.filter( function( job ) {
      return ! job.isFinished();
    } );

    if ( ! activeJobs.length ) {
      return;
    }

    activeUploadJob = null;

    for ( var i = 0; i < activeJobs.length; i++ ) {
      activeJobs[ i ].cancel();
      if ( activeJobs[ i ]._transferStarted ) {
        upload_error_callback( activeJobs[ i ] );
      }
    }
    jobs = [];
    currentJob = null;
    recreate_file_input( file_select_input_name, file_select_input_class );
    setOverlayOpen( false );
  }

  function releaseValidationSlot( job ) {
    if ( job._validating ) {
      job._validating = false;
      validationsInFlight = Math.max( 0, validationsInFlight - 1 );
    }
  }

  /**
   * Check the queued files ahead of the upload, so that the user learns about
   * a broken file right away and not once the files before it are uploaded.
   */
  function processValidationQueue() {
    for ( var i = 0; i < jobs.length && validationsInFlight < max_concurrent_validations; i++ ) {
      if ( jobs[ i ].status === 'queued' ) {
        validateJob( jobs[ i ] );
      }
    }

    processNextJob();
  }

  function validateJob( job ) {
    if ( ! validate_file ) {
      job.status = 'ready';
      return;
    }

    job.status = 'validating';
    job._validating = true;
    validationsInFlight++;

    renderOverlay();

    job.validator = validate_file( job, {
      onSuccess: function( result ) {
        if ( job.isFinished() ) {
          return;
        }

        releaseValidationSlot( job );
        job.validator = null;
        job.validation = result || null;
        job.status = 'ready';

        processValidationQueue();
        renderOverlay();
      },
      onError: function( message ) {
        if ( job.isFinished() ) {
          return;
        }

        job.validator = null;
        failJob( job, message, false );
      }
    } ) || null;
  }

  function processNextJob() {
    if ( activeUploadJob ) {
      return;
    }

    for ( var i = 0; i < jobs.length; i++ ) {
      if ( jobs[ i ].status === 'ready' ) {
        runJob( jobs[ i ] );
        return;
      }
    }
  }

  function runJob( job ) {
    activeUploadJob = job;
    currentJob = job;
    job._transferStarted = true;
    markJobActive( job );

    syncJobUi( job, 'start' );

    function releaseUploadSlot() {
      if ( activeUploadJob === job ) {
        activeUploadJob = null;
      }
      processNextJob();
    }

    function handleError( message ) {
      if ( job.isFinished() ) {
        return;
      }

      failJob( job, message, false );
      upload_error_callback( job );
    }

    function handleComplete( data ) {
      if ( job.isFinished() ) {
        return;
      }

      job.status = 'processing';
      job.loaded = job.total;
      job.speed = 0;

      // Transfer finished; start the next queued upload while post-upload processing runs
      releaseUploadSlot();

      syncJobUi( job, 'processing' );

      var postProcessError = false;

      function setPostProcessError( resp ) {
        postProcessError = resp && typeof resp.error === 'string' && resp.error
          ? resp.error
          : 'Upload finished, but processing the video failed.';
      }

      function finalizeComplete() {
        if ( job.status === 'cancelled' || job.status === 'error' ) {
          return;
        }

        if ( postProcessError ) {
          // Keep the message if the success callback already set one using update_progress_bar_text()
          if ( job.statusHtml ) {
            failJob( job, job.statusHtml, true );
          } else {
            failJob( job, postProcessError, false );
          }
          return;
        }

        job.status = 'completed';
        markJobInactive( job );
        syncJobUi( job, 'finished' );
      }

      var callbackResult;
      if ( upload_success_callback ) {
        callbackResult = upload_success_callback( data, job );
      }

      if ( callbackResult && typeof callbackResult.done === 'function' && typeof callbackResult.fail === 'function' ) {
        callbackResult
          .done( function( resp ) {
            if ( resp && resp.error ) {
              setPostProcessError( resp );
            }
          } )
          .fail( function() {
            setPostProcessError();
          } );
      }

      if ( callbackResult && typeof callbackResult.always === 'function' ) {
        callbackResult.always( finalizeComplete );
      } else if ( callbackResult && typeof callbackResult.then === 'function' ) {
        callbackResult.then(
          function( resp ) {
            if ( resp && resp.error ) {
              setPostProcessError( resp );
            }
            finalizeComplete();
          },
          function() {
            setPostProcessError();
            finalizeComplete();
          }
        );
      } else {
        finalizeComplete();
      }
    }

    job.status = 'preparing';
    renderOverlay();

    upload_start_callback( job );

    if ( ! create_transport ) {
      handleError( 'Upload failed: no upload transport configured.' );
      return;
    }

    job.transport = create_transport( job, {
      onPrepareCompleted: function() {
        if ( job.isFinished() ) {
          return;
        }
        job.status = 'uploading';
        syncJobUi( job, 'uploading' );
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
        updateOverlayJobProgress( job );
      },
      onComplete: handleComplete,
      onError: handleError
    } );

    if ( job.transport && typeof job.transport.start === 'function' ) {
      job.transport.start();
    }
  }

  /**
   * Queue a single File, or a FileList/array of them.
   * Nothing is returned as the files might only be queued once the upload lock is acquired.
   */
  function upload( filesInput ) {
    if ( ! filesInput ) {
      return;
    }

    var files = typeof filesInput.length === 'number' ? Array.prototype.slice.call( filesInput ) : [ filesInput ];
    if ( ! files.length ) {
      return;
    }

    if ( ! isMultiple ) {
      if ( currentJob && ! currentJob.isFinished() ) {
        return;
      }
      files = [ files[ 0 ] ];
    }

    acquireUploadLock( function() {
      queueFiles( files );
    } );
  }

  function queueFiles( files ) {
    // Starting a new batch after previous uploads finished: clear old finished items
    if ( jobs.length && ! hasAnyActiveJobs() ) {
      jobs = [];
    }

    var createdJobs = [];
    var skippedCount = 0;
    for ( var i = 0; i < files.length; i++ ) {
      var file = files[ i ];
      var preflightResult = preflight_check ? preflight_check( file ) : true;
      if ( preflightResult === false ) {
        break;
      }

      var preflightError = ( preflightResult && typeof preflightResult === 'object' && preflightResult.error )
        ? preflightResult.error
        : ( typeof preflightResult === 'string' && preflightResult.length ? preflightResult : '' );

      // No overlay (front-end) to show the error row in
      if ( preflightError && ! $overlay.length ) {
        alert( preflightError );
        break;
      }

      // Every unfinished upload counts, including those waiting for their turn
      if ( ! preflightError && activeJobCount >= max_queue_size ) {
        skippedCount++;
        continue;
      }

      var job = createJob( file, captureDefaultContext( file ) );
      if ( preflightError ) {
        job.status = 'error';
        job.error = preflightError;
      } else {
        markJobActive( job );

        // The file check runs before the upload starts, so block another upload from now on
        if ( ! isMultiple ) {
          currentJob = job;
        }
      }

      jobs.push( job );
      createdJobs.push( job );
    }

    if ( createdJobs.length ) {
      renderOverlay();

      processValidationQueue();
    }

    if ( skippedCount ) {
      alert(
        ( skippedCount === 1 ? '1 file was' : skippedCount + ' files were' ) + ' not added. '
        + 'You can only queue up to ' + max_queue_size + ' uploads at once.'
      );
    }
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
    $uploadButton = $targetDiv.find( '.fv-player-upload-buttons > button' ).first();
    $uploadInput = $targetDiv.find( file_select_input_class ? '.' + file_select_input_class : 'input[type="file"]' );

    if ( $targetOverlay && $targetOverlay.length ) {
      $overlay = $targetOverlay;
      $overlayCard = $targetOverlay.find( '.fv-player-upload-overlay-card' );
      $overlayTitle = $targetOverlay.find( '.fv-player-upload-overlay-title' );
      $overlayFolder = $targetOverlay.find( '.fv-player-upload-overlay-folder' );
      $overlayItems = $targetOverlay.find( '.fv-player-upload-overlay-items' );
      $overlayCancel = $targetOverlay.find( '.fv-player-upload-overlay-cancel' );
      $overlayClose = $targetOverlay.find( '.fv-player-upload-overlay-close' );
    }
  }

  function registerCancelHandler() {
    if ( window.fv_player_media_browser && typeof window.fv_player_media_browser.register_upload_cancel_handler === 'function' ) {
      window.fv_player_media_browser.register_upload_cancel_handler( cancelAllUploads );
    }
  }

  function initOverlayElement( $host ) {
    if ( ! $host.length ) {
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
      + '<div class="fv-player-upload-overlay-items"></div>'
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
      var activeCount = computeBatchStats().activeCount;
      if ( activeCount > 0 ) {
        var confirmMessage = activeCount > 1
          ? 'Are you sure you want to cancel all ' + activeCount + ' remaining uploads?'
          : 'Are you sure you want to cancel this upload?';
        if ( ! window.confirm( confirmMessage ) ) {
          return;
        }
      }
      cancelAllUploads();
    } );

    $panel.find( '.fv-player-upload-overlay-close' ).on( 'click', function() {
      jobs = [];
      setOverlayOpen( false );
    } );

    // Allow dropping additional files directly onto the overlay while a batch is uploading
    if ( isMultiple ) {
      var dragDepth = 0;

      $panel.on( 'dragenter', function( e ) {
        var dt = e.originalEvent && e.originalEvent.dataTransfer;
        if ( ! dt || ! dt.types || Array.prototype.indexOf.call( dt.types, 'Files' ) === -1 ) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        dragDepth++;
        $panel.find( '.fv-player-upload-overlay-card' ).addClass( 'is-dragover' );
      } );

      $panel.on( 'dragover', function( e ) {
        e.preventDefault();
        e.stopPropagation();
      } );

      $panel.on( 'dragleave', function( e ) {
        e.preventDefault();
        e.stopPropagation();
        dragDepth = Math.max( 0, dragDepth - 1 );
        if ( dragDepth === 0 ) {
          $panel.find( '.fv-player-upload-overlay-card' ).removeClass( 'is-dragover' );
        }
      } );

      $panel.on( 'drop', function( e ) {
        e.preventDefault();
        e.stopPropagation();
        dragDepth = 0;
        $panel.find( '.fv-player-upload-overlay-card' ).removeClass( 'is-dragover' );

        var droppedFiles = e.originalEvent && e.originalEvent.dataTransfer && e.originalEvent.dataTransfer.files;
        if ( droppedFiles && droppedFiles.length ) {
          upload( droppedFiles );
        }
      } );
    }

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
      upload_button_text = options.upload_button_text || 'Upload';

    var buttonsWrapClasses = joinClasses( [ prefixClass( 'buttons' ), 'fv-player-upload-buttons' ] );

    $uploadButton = $( '<button type="button" class="button media-button button-primary button-large ' + upload_button_class + '">' + upload_button_text + '</button>' );

    var $buttons = $( '<div class="' + buttonsWrapClasses + '"></div>' );
    $buttons.append( $uploadButton );

    if ( options.upload_button_extra_html ) {
      $buttons.append( options.upload_button_extra_html );
    }

    $targetDiv.append( $buttons );

    bindElements( $targetDiv, $targetOverlay );

    recreate_file_input( file_select_input_name, file_select_input_class );

    $uploadButton.on( 'click', function() {
      $uploadInput.trigger( 'click' );
    } );
  }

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
        upload( isMultiple ? files : files[ 0 ] );
      }
    } );
  }

  return {
    supports_multiple: isMultiple,
    update_progress_bar_text: function( txt ) {
      // Legacy single-file callers (older fv-player-coconut) call update_progress_bar_text()
      // instead of job.setStatus() / job.failHtml()
      if ( jobs.length === 1 ) {
        jobs[ 0 ].statusHtml = txt;
        $overlayItems.find( '.fv-player-upload-overlay-status' ).html( txt );
      }
    },
    // Kept so that existing add-ons calling it do not break, the overlay hides its own progress bar
    hide_progress_bar: function() {},
    upload: upload,
    recreate_file_input: recreate_file_input,
    cancel_all: cancelAllUploads,
    get_jobs: function() {
      return jobs.slice();
    }
  };
}
