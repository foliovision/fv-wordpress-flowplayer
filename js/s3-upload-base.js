/*global S3MultiUpload, fv_flowplayer_init_media_uploader*/
/*exported fv_flowplayer_init_s3_uploader*/

function fv_flowplayer_init_s3_uploader( options ) {
  options = options || {};

  var
    $ = jQuery,
    min_duration = options.min_duration,
    max_duration = options.max_duration,
    vertical_only = options.vertical_only;

  function preflightCheck( file ) {
    if ( ! ( window.File && window.FileReader && window.FileList && window.Blob && window.Blob.prototype.slice ) ) {
      alert( 'You are using an unsupported browser. Please update your browser.' );
      return false;
    }

    if ( ! file || typeof file === 'undefined' ) {
      return false;
    }

    if ( file.size < 5242880 ) {
      return { error: 'Only files upwards 5MB can be uploaded using this uploader.' };
    }

    return true;
  }

  /**
   * Check video properties prior to video upload.
   * This is not 100% reliable, but if the browser supports the video type,
   * it will get proper duration, width and height. It even supports the video
   * rotation using "displaymatrix: rotation of -90.00 degrees" as reported by
   * ffprobe.
   */
  function validateVideoMetadata( job, callbacks ) {
    var cancelled = false;
    var videoUrl = URL.createObjectURL( job.file );
    var video = document.createElement( 'video' );

    function cleanup() {
      video.removeEventListener( 'loadedmetadata', onLoadedMetadata );
      video.removeEventListener( 'error', onError );
      URL.revokeObjectURL( videoUrl );
      video.removeAttribute( 'src' );
    }

    function onLoadedMetadata() {
      cleanup();
      if ( cancelled ) {
        return;
      }

      if ( video.duration ) {
        if ( min_duration && min_duration.value && video.duration < min_duration.value ) {
          callbacks.onError( min_duration.msg );
          return;
        } else if ( max_duration && max_duration.value && video.duration > max_duration.value ) {
          callbacks.onError( max_duration.msg );
          return;
        }
      }

      if ( video.videoWidth && video.videoHeight ) {
        if ( vertical_only && vertical_only.value && video.videoWidth > video.videoHeight ) {
          callbacks.onError( vertical_only.msg );
          return;
        }
      }

      callbacks.onSuccess();
    }

    function onError() {
      cleanup();
      if ( cancelled ) {
        return;
      }

      callbacks.onSuccess();
    }

    video.addEventListener( 'loadedmetadata', onLoadedMetadata );
    video.addEventListener( 'error', onError );
    video.src = videoUrl;

    return {
      cancel: function() {
        if ( cancelled ) {
          return;
        }
        cancelled = true;
        cleanup();
      }
    };
  }

  function createS3Instance( job ) {
    var s3Options = $.extend( {}, options );
    if ( job.context && typeof job.context.folder === 'string' && job.context.folder ) {
      s3Options.folder = job.context.folder;
    }

    return new S3MultiUpload( job.file, s3Options );
  }

  function validateFile( job, callbacks ) {
    var cancelled = false;
    var activeS3 = null;

    var metadataCheck = validateVideoMetadata( job, {
      onSuccess: function() {
        if ( cancelled ) {
          return;
        }

        if ( typeof S3MultiUpload !== 'function' || typeof S3MultiUpload.prototype.validate !== 'function' ) {
          callbacks.onSuccess();
          return;
        }

        var s3upload = createS3Instance( job );
        activeS3 = s3upload;
        s3upload.onValidationSuccess = function() {
          activeS3 = null;
          if ( cancelled ) {
            return;
          }
          job.s3upload = s3upload;
          callbacks.onSuccess();
        };
        s3upload.onValidationError = function( error ) {
          activeS3 = null;
          if ( cancelled ) {
            return;
          }
          callbacks.onError( error );
        };
        s3upload.validate();
      },
      onError: function( error ) {
        if ( cancelled ) {
          return;
        }
        callbacks.onError( error );
      }
    } );

    return {
      cancel: function() {
        if ( cancelled ) {
          return;
        }
        cancelled = true;
        if ( metadataCheck && typeof metadataCheck.cancel === 'function' ) {
          metadataCheck.cancel();
        }
        if ( activeS3 && typeof activeS3.cancel === 'function' ) {
          activeS3.cancel();
        }
        activeS3 = null;
      }
    };
  }

  function createS3Transport( job, callbacks ) {
    var s3upload = job.s3upload || createS3Instance( job );
    job.s3upload = null;

    s3upload.onServerError = function( command, jqXHR, textStatus, errorThrown ) {
      console.log( command, jqXHR, textStatus, errorThrown );
      callbacks.onError( 'Upload failed. ' + textStatus );
    };

    s3upload.onS3UploadError = function( xhr ) {
      console.log( xhr );
      callbacks.onError( 'Upload failed.' );
    };

    s3upload.onProgressChanged = function( uploadedSize, totalSize, speed ) {
      callbacks.onProgress( uploadedSize, totalSize, speed );
    };

    s3upload.onPrepareCompleted = function() {
      callbacks.onPrepareCompleted();
    };

    s3upload.onUploadCompleted = function( data ) {
      callbacks.onComplete( data );
    };

    s3upload.onValidationError = function( error ) {
      callbacks.onValidationError( error );
    };

    return {
      start: function() {
        s3upload.start();
      },
      cancel: function() {
        s3upload.cancel();
      }
    };
  }

  return fv_flowplayer_init_media_uploader( $.extend( {}, options, {
    debug_prefix: 'FV Player S3 Uploader',
    class_prefix: 'fv-player-s3-upload',
    preflight_check: preflightCheck,
    validate_file: validateFile,
    create_transport: createS3Transport
  } ) );
}
