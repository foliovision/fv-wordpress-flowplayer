function S3MultiUpload( file, options ) {
    let ajaxurl = false;
    if ( window.fv_flowplayer_browser ) {
      ajaxurl = window.fv_flowplayer_browser.ajaxurl;
    } else if ( window.fv_player_s3_uploader ) {
      ajaxurl = window.fv_player_s3_uploader.ajaxurl;
    }

    if ( ! ajaxurl ) {
      console.error( 'S3MultiUpload: ajaxurl not found' );
      return;
    }

    this.PART_SIZE = 100 * 1024 * 1024; // 100 MB per chunk
//    this.PART_SIZE = 5 * 1024 * 1024 * 1024; // Minimum part size defined by aws s3 is 5 MB, maximum 5 GB
    this.SERVER_LOC = ajaxurl + '?'; // Location of our server where we'll send all AWS commands and multipart instructions
    this.completed = false;
    this.file = file;
    
    // Sanitize the filename to only allow letters, numbers, and hyphens
    var sanitizedFilename = this.sanitizeFilename(this.file.name);
    
    this.fileInfo = {
        name: sanitizedFilename,
        type: this.file.type,
        size: this.file.size,
        lastModifiedDate: this.file.lastModifiedDate
    };
    this.sendBackData = null;
    this.uploadXHR = [];
    this.validationXHR = null;
    this.createXHR = null;
    this.completeXHR = null;
    this.retryTimers = [];
    this.lastProgressUpdate = 0;
    this.folder = ( options && typeof options.folder === 'string' && options.folder.length ) ? options.folder : null;
    // Progress monitoring
    this.byterate = []
    this.lastUploadedSize = []
    this.lastUploadedTime = []
    this.loaded = [];
    this.total = [];
    this.chunkRetries = {};
    this.maxRetries = 4;
    this.retryBackoffTimeout = 15000; // ms
    this.completeErrors = 1;
    this.validationChunkSize = 5 * 1024 * 1024;

    // Limit parallel part PUTs. Firing every part at once stalls or drops
    // transfers on high-latency routes and used to finalize a truncated object.
    this.MAX_CONCURRENT_PARTS = 4;
    if ( options && options.max_concurrent_parts ) {
      this.MAX_CONCURRENT_PARTS = parseInt( options.max_concurrent_parts, 10 ) || 4;
    }
    this.partSignedData = [];
    this.nextPartToStart = 0;
    this.partsInFlight = 0;
    this.successfulParts = 0;
    this.uploadStopped = false;
    
    // Nonces - will be set after validation
    this.create_multiupload_nonce = null;
    this.multiupload_send_part_nonce = null;
    this.multiupload_abort_nonce = null;
    this.multiupload_complete_nonce = null;

    this.min_duration = options.min_duration;
    this.min_duration_msg = options.min_duration_msg;
    this.max_duration = options.max_duration;
    this.max_duration_msg = options.max_duration_msg;
    this.vertical_only = options.vertical_only;
    this.vertical_only_msg = options.vertical_only_msg;
}

/**
 * Sanitizes filename to only allow letters, numbers, and hyphens
 * @param {string} filename The original filename
 * @returns {string} The sanitized filename
 */
S3MultiUpload.prototype.sanitizeFilename = function(filename) {
    // Remove file extension first
    var lastDotIndex = filename.lastIndexOf('.');
    var name = filename.substring(0, lastDotIndex);
    var extension = filename.substring(lastDotIndex);
    
    // Sanitize the name part: keep only letters, numbers, and hyphens
    // Replace any characters that are not letters, numbers, or hyphens with hyphens
    // Also replace multiple consecutive hyphens with a single hyphen
    var sanitizedName = name.replace(/[^a-zA-Z0-9-]/g, '-').replace(/-+/g, '-');
    
    // Remove leading and trailing hyphens
    sanitizedName = sanitizedName.replace(/^-+|-+$/g, '');
    
    // If the sanitized name is empty, use 'file'
    if (!sanitizedName) {
        sanitizedName = 'file';
    }
    
    // Return the sanitized name with the original extension
    return sanitizedName + extension;
};

/**
 * Uploads the first 5MB of the file for validation, onValidationSuccess() or onValidationError() tells the result.
 * Then pass the onValidationSuccess() data to start() to upload the file.
 */
S3MultiUpload.prototype.validateFile = function() {
    var self = this;

    // Create a blob with the first 1MB of the file
    var validationBlob = this.file.slice(0, this.validationChunkSize);
    
    // Create FormData to send the file chunk
    var formData = new FormData();
    formData.append('action', 'validate_file_upload');
    formData.append('file_chunk', validationBlob, this.fileInfo.name);
    formData.append('file_info', JSON.stringify(this.fileInfo));
    formData.append('nonce', window.fv_player_s3_uploader.validate_file_nonce || '');

    this.validationXHR = jQuery.ajax({
        url: self.SERVER_LOC,
        type: 'POST',
        data: formData,
        processData: false,
        contentType: false,
        xhr: function() {
            var xhr = new window.XMLHttpRequest();
            xhr.upload.addEventListener('progress', function(e) {
                if (e.lengthComputable && !self.uploadStopped) {
                    var percentComplete = (e.loaded / e.total) * 100;
                    self.onValidationProgress(percentComplete);
                }
            }, false);
            return xhr;
        }
    }).done(function(data) {
        self.validationXHR = null;
        if ( self.uploadStopped ) {
            return;
        }
        if ( data.file_analysis ) {
            
            if ( data.file_analysis.duration ) {
                if ( self.min_duration && self.min_duration.value && data.file_analysis.duration < self.min_duration.value ) {
                    self.onValidationError( self.min_duration.msg );
                    return;
                } else if ( self.max_duration && self.max_duration.value && data.file_analysis.duration > self.max_duration.value ) {
                    self.onValidationError( self.max_duration.msg );
                    return;
                }
            }

            if ( data.file_analysis.height ) {
                if ( self.vertical_only && self.vertical_only.value && data.file_analysis.width > data.file_analysis.height ) {
                    self.onValidationError( self.vertical_only.msg );
                    return;
                }
            }
        }

        if (data.error) {
            self.onValidationError(data.error);
        } else {
            self.onValidationSuccess(data);
        }
    }).fail( function(jqXHR, textStatus, errorThrown) {
        self.validationXHR = null;
        if ( self.uploadStopped ) {
            return;
        }
        // Try to extract as much info as possible from the jqXHR object
        var errorMsg = 'Validation request failed: ' + textStatus;

        // Check for HTTP status
        if (jqXHR.status) {
            errorMsg += ' (HTTP ' + jqXHR.status + ')';

            // HTTP 413 Content Too Large
            if ( 413 === parseInt( jqXHR.status ) ) {
                errorMsg += ' - File size is too large.';
            }
        }

        // Try to extract server response text
        if (jqXHR.responseText) {
            // Try to parse as JSON for any structured error message
            try {
                var responseJson = JSON.parse(jqXHR.responseText);
                if (responseJson.error) {
                    errorMsg += ' - ' + responseJson.error;
                } else if (responseJson.message) {
                    errorMsg += ' - ' + responseJson.message;
                } else {
                    errorMsg += ' - ' + jqXHR.responseText;
                }
            } catch (e) {
                // Not JSON, but check if there's HTML—strip tags before appending the response
                var rawResponse = jqXHR.responseText;
                if (typeof rawResponse === "string") {
                    // Create a temporary DOM element and extract text content to strip HTML tags
                    var tempDiv = document.createElement('div');
                    tempDiv.innerHTML = rawResponse;
                    rawResponse = tempDiv.textContent || tempDiv.innerText || "";
                }

                // If s3-ajax.php responded with "Error: action not set!", then it's likely because the entire request got broken due to running into the limit of upload size.
                if ( 'Error: action not set!' === rawResponse ) {
                    errorMsg = ' - File size is too large.';
                }

                errorMsg += ' - ' + rawResponse;
            }
        }

        // If there's an explicit error passed by jQuery as errorThrown, add it too
        if (errorThrown) {
            errorMsg += ' (' + errorThrown + ')';
        }

        // Resolve the full request URL to be able to compare it with the page URL
        var requestUrl = self.SERVER_LOC;
        try {
            requestUrl = new URL( self.SERVER_LOC, window.location.href ).href;
        } catch (e) {}

        var isMixedContent = 'https:' === window.location.protocol && 0 === requestUrl.indexOf( 'http:' );

        // HTTP status 0 means the request did not complete at all, so PHP likely never received it
        if ( ! jqXHR.status && 'abort' !== textStatus ) {
            if ( isMixedContent ) {
                errorMsg += ' - The upload URL ' + requestUrl + ' uses http:// while this page uses https://, so the browser blocked it. Please check the WordPress Address (URL) and Site Address (URL) in Settings -> General.';
            } else {
                errorMsg += ' - Unable to reach ' + requestUrl + '. The connection was blocked or dropped, please check your server firewall or security plugin.';
            }
        }

        console.error( 'FV Player S3 Upload: Validation request failed', {
            requestUrl: requestUrl,
            pageUrl: window.location.href,
            isMixedContent: isMixedContent,
            textStatus: textStatus,
            errorThrown: errorThrown,
            status: jqXHR.status,
            statusText: jqXHR.statusText,
            readyState: jqXHR.readyState,
            responseHeaders: jqXHR.getAllResponseHeaders ? jqXHR.getAllResponseHeaders() : '',
            responseText: jqXHR.responseText ? jqXHR.responseText.substring( 0, 2000 ) : '',
            validationChunkSize: self.validationChunkSize,
            fileInfo: self.fileInfo
        } );

        self.onValidationError(errorMsg);
    });
};

/**
 * Creates the multipart upload
 */
S3MultiUpload.prototype.createMultipartUpload = function() {
    var self = this;
    var targetFolder = self.folder !== null
      ? self.folder
      : ( window.fv_player_media_browser ? fv_player_media_browser.get_current_folder() : '' );

    if ( targetFolder ) {
      self.fileInfo.name = targetFolder.replace( /\/+$/, '' ) + '/' + self.fileInfo.name;
    } else {
      // TODO: Make sure this cannot be changed by the user.
      self.fileInfo.name = 'frontend/' + self.fileInfo.name;
    }

    // TODO: Force some folder for user uploads

    this.createXHR = jQuery.post(self.SERVER_LOC, {
        action: 'create_multiupload',
        fileInfo: self.fileInfo,
        nonce: this.create_multiupload_nonce
    }).done(function(data) {
        self.createXHR = null;
        if ( self.uploadStopped ) {
          return;
        }
        if( data.error ) {
          self.onServerError('create', null, data.error, null);
        } else {
          self.sendBackData = data;
          self.uploadParts();
        }
    }).fail(function(jqXHR, textStatus, errorThrown) {
        self.createXHR = null;
        if ( self.uploadStopped ) {
          return;
        }
        self.onServerError('create', jqXHR, textStatus, errorThrown);
    });
};

/**
 * Store the nonces from validation response
 *
 * @param {object} data Response of the validate_file_upload request
 */
S3MultiUpload.prototype.applyValidationData = function(data) {
    this.create_multiupload_nonce = data.create_multiupload_nonce;
    this.multiupload_send_part_nonce = data.multiupload_send_part_nonce;
    this.multiupload_abort_nonce = data.multiupload_abort_nonce;
    this.multiupload_complete_nonce = data.multiupload_complete_nonce;
};

/**
 * Set the Betube video submission fields once the file upload starts
 *
 * @param {object} data Response of the validate_file_upload request
 */
S3MultiUpload.prototype.fillFormFields = function(data) {
    if ( ! data.file_analysis ) {
        return;
    }

    if ( data.file_analysis.duration_hms ) {
        jQuery( 'body.wp-theme-betube [name=post_time]' ).val( data.file_analysis.duration_hms );
    }

    if ( data.file_analysis.height ) {
        jQuery( 'body.wp-theme-betube [name=post_quality]' ).val( data.file_analysis.height + 'p' );
    }
};

/**
 * Call this function to start uploading to server
 *
 * @param {object} validationData onValidationSuccess() data of the validate() call
 */
S3MultiUpload.prototype.start = function(validationData) {
    this.applyValidationData(validationData);
    this.fillFormFields(validationData);
    this.createMultipartUpload();
};

/** private */
S3MultiUpload.prototype.uploadParts = function() {
    var blobs = this.blobs = [], promises = [];
    var start = 0;
    var end, blob;
    var partNum = 0;

    while(start < this.file.size) {
        end = Math.min(start + this.PART_SIZE, this.file.size);
        var filePart = this.file.slice(start, end);
        // this is to prevent push blob with 0Kb
        if (filePart.size > 0)
            blobs.push(filePart);
        start = this.PART_SIZE * ++partNum;
    }

    for (var i = 0; i < blobs.length; i++) {
        blob = blobs[i];
        promises.push(this.uploadXHR[i]=jQuery.post(this.SERVER_LOC, {
            action: 'multiupload_send_part',
            sendBackData: this.sendBackData,
            partNumber: i+1,
            contentLength: blob.size,
            nonce: this.multiupload_send_part_nonce
        }));
    }

    var self = this;
    jQuery.when.apply(null, promises)
     .then(
       function() {
         if ( self.uploadStopped ) {
           return;
         }
         self.sendAll.apply( self, arguments );
       },
       function( jqXHR, textStatus, errorThrown ) {
         if ( self.uploadStopped ) {
           return;
         }
         self.onServerError( 'part', jqXHR, textStatus, errorThrown );
       }
     )
     .done(function() {
       if ( ! self.uploadStopped ) {
         self.onPrepareCompleted();
       }
     });
};

/**
 * Queue signed part URLs and start a limited number of PUTs.
 */
S3MultiUpload.prototype.sendAll = function() {
    var blobs = this.blobs;
    var length = blobs.length;
    var i;

    this.partSignedData = [];
    if ( length === 1 ) {
        this.partSignedData[0] = arguments[0];
    } else {
        for ( i = 0; i < length; i++ ) {
            this.partSignedData[i] = arguments[i][0];
        }
    }

    this.nextPartToStart = 0;
    this.partsInFlight = 0;
    this.successfulParts = 0;
    this.uploadStopped = false;
    this.fillUploadSlots();
};

/**
 * Start more part PUTs until the concurrency cap is reached.
 */
S3MultiUpload.prototype.fillUploadSlots = function() {
    var index;

    if ( this.uploadStopped ) {
        return;
    }

    while ( this.partsInFlight < this.MAX_CONCURRENT_PARTS && this.nextPartToStart < this.blobs.length ) {
        index = this.nextPartToStart++;
        this.partsInFlight++;
        this.sendToS3( this.partSignedData[index], this.blobs[index], index );
    }
};
/**
 * Used to send each uploadPart
 * @param  array data  parameters of the part
 * @param  blob blob  data bytes
 * @param  integer index part index (base zero)
 */
S3MultiUpload.prototype.sendToS3 = function(data, blob, index) {
    var self = this;
    var url = data['url'];
    var size = blob.size;
    var request;

    if ( this.uploadStopped ) {
        return;
    }

    request = self.uploadXHR[index] = new XMLHttpRequest();
    request.onreadystatechange = function() {
        if (request.readyState !== 4) { // 4 is DONE
            return;
        }

        // on abort, don't count that as an error - aborted is a manually added field, since status would be 0 whether
        // we aborted manually or an Internet connection interrupt occured, so that's no use to us
        if ( request.aborted || self.uploadStopped ) {
            return;
        }

        if (request.status !== 200) {
            // check if we should retry this transfer of fail
            if (!self.chunkRetries[url] || self.chunkRetries[url] < self.maxRetries) {
                if (!self.chunkRetries[url]) {
                    self.chunkRetries[url] = 1;
                } else {
                    self.chunkRetries[url]++;
                }

                // Keep this slot occupied while retrying the same part.
                var retryTimer = setTimeout(function () {
                    if ( self.uploadStopped ) {
                        return;
                    }
                    self.sendToS3(data, blob, index);
                }, self.retryBackoffTimeout * self.chunkRetries[url]);
                self.retryTimers.push( retryTimer );
            } else {
                self.uploadStopped = true;
                self.partsInFlight--;
                self.updateProgress();
                self.onS3UploadError(request);
            }
            return;
        }

        self.total[index] = size;
        self.loaded[index] = size;
        self.partsInFlight--;
        self.successfulParts++;
        self.updateProgress();
        self.fillUploadSlots();
    };

    request.upload.onprogress = function(e) {
        if (e.lengthComputable) {
            self.total[index] = size;
            self.loaded[index] = e.loaded;
            if (self.lastUploadedTime[index])
            {
                var time_diff=(new Date().getTime() - self.lastUploadedTime[index])/1000;
                if (time_diff > 0.005) // 5 miliseconds has passed
                {
                    var byterate=(self.loaded[index] - self.lastUploadedSize[index])/time_diff;
                    self.byterate[index] = byterate;
                    self.lastUploadedTime[index]=new Date().getTime();
                    self.lastUploadedSize[index]=self.loaded[index];
                }
            }
            else
            {
                self.byterate[index] = 0;
                self.lastUploadedTime[index]=new Date().getTime();
                self.lastUploadedSize[index]=self.loaded[index];
            }
            // Throttle progress updates across parallel part XHRs without starving
            // updates if part 0 stalls or finishes early.
            var now = new Date().getTime();
            if ( now - self.lastProgressUpdate > 50 || e.loaded === size ) {
                self.lastProgressUpdate = now;
                self.updateProgress();
            }
        }
    };
    request.open('PUT', url, true);
    request.send(blob);
};

/**
 * Abort multipart upload
 */
S3MultiUpload.prototype.cancel = function() {
    var self = this;
    this.uploadStopped = true;
    for (var t = 0; t < this.retryTimers.length; ++t) {
        clearTimeout( this.retryTimers[t] );
    }
    this.retryTimers = [];

    if ( this.validationXHR && typeof this.validationXHR.abort === 'function' ) {
        this.validationXHR.abort();
        this.validationXHR = null;
    }
    if ( this.createXHR && typeof this.createXHR.abort === 'function' ) {
        this.createXHR.abort();
        this.createXHR = null;
    }
    if ( this.completeXHR && typeof this.completeXHR.abort === 'function' ) {
        this.completeXHR.abort();
        this.completeXHR = null;
    }

    for (var i=0; i<this.uploadXHR.length; ++i) {
        if ( ! this.uploadXHR[i] ) {
            continue;
        }
        this.uploadXHR[i].aborted = true;
        this.uploadXHR[i].abort();
    }

    if ( self.sendBackData && self.multiupload_abort_nonce ) {
        jQuery.post(self.SERVER_LOC, {
            action: 'multiupload_abort',
            sendBackData: self.sendBackData,
            nonce: self.multiupload_abort_nonce
        }).done(function() {

        });
    }
};

/**
 * Complete multipart upload
 */
S3MultiUpload.prototype.completeMultipartUpload = function() {
    var self = this;

    if (this.completed || this.uploadStopped) return;

    self.completed = true; // prevent multiple calls to this function

    this.completeXHR = jQuery.post(self.SERVER_LOC, {
        action: 'multiupload_complete',
        sendBackData: self.sendBackData,
        nonce: this.multiupload_complete_nonce
    }).done(function(data) {
        self.completeXHR = null;
        if ( self.uploadStopped ) {
            return;
        }
        self.onUploadCompleted(data);
        self.completeErrors = 1;

    }).fail(function(jqXHR, textStatus, errorThrown) {
        self.completeXHR = null;
        if ( self.uploadStopped ) {
            return;
        }
        // if we had an error, retry and only show error if at least 3 completion requests fail
        if ( self.completeErrors++ > 3 ) {
            self.onServerError('complete', jqXHR, textStatus, errorThrown);
            self.completeErrors = 1;
            self.completed = true;
        } else {
            var retryTimer = setTimeout( function() {
                if ( self.uploadStopped ) {
                    return;
                }
                self.completed = false;
                self.completeMultipartUpload();
            }, self.completeErrors * self.retryBackoffTimeout );
            self.retryTimers.push( retryTimer );
        }
    });
};

/**
 * Track progress, propagate event, and check for completion
 */
S3MultiUpload.prototype.updateProgress = function() {
    var total=0;
    var loaded=0;
    var byterate=0.0;
    for (var i=0; i<this.total.length; ++i) {
        loaded += +this.loaded[i] || 0;
        total += this.total[i];
        if (this.loaded[i]!=this.total[i])
        {
            // Only count byterate for active transfers
            byterate += +this.byterate[i] || 0;
        }
    }
    // Finalize only after every part has returned HTTP 200, not when the
    // in-flight subset looks complete (that produced truncated objects).
    if ( this.blobs && this.successfulParts === this.blobs.length ) {
        this.completeMultipartUpload();
    }
    total=this.fileInfo.size;
    this.onProgressChanged(loaded, total, byterate);
};

// Overridable events:

/**
 * Overrride this function to catch errors occured when communicating to your server
 *
 * @param {type} command Name of the command which failed,one of 'CreateMultipartUpload', 'SignUploadPart','CompleteMultipartUpload'
 * @param {type} jqXHR jQuery XHR
 * @param {type} textStatus resonse text status
 * @param {type} errorThrown the error thrown by the server
 */
S3MultiUpload.prototype.onServerError = function(command, jqXHR, textStatus, errorThrown) {};

/**
 * Overrride this function to catch errors occured when uploading to S3
 *
 * @param XMLHttpRequest xhr the XMLHttpRequest object
 */
S3MultiUpload.prototype.onS3UploadError = function(xhr) {};

/**
 * Override this function to show user update progress
 *
 * @param {type} uploadedSize is the total uploaded bytes
 * @param {type} totalSize the total size of the uploading file
 * @param {type} speed bytes per second
 */
S3MultiUpload.prototype.onProgressChanged = function(uploadedSize, totalSize, bitrate) {};

/**
 * Override this method to execute something when upload finishes
 *
 */
S3MultiUpload.prototype.onUploadCompleted = function(serverData) {};
/**
 * Override this method to execute something when part preparation is completed
 *
 */
S3MultiUpload.prototype.onPrepareCompleted = function() {};

/**
 * Override this method to handle validation progress updates
 *
 * @param {number} percentComplete Percentage of validation upload completed (0-100)
 */
S3MultiUpload.prototype.onValidationProgress = function(percentComplete) {};

/**
 * Override this method to handle successful file validation
 *
 * @param {object} data Response data from validation server
 */
S3MultiUpload.prototype.onValidationSuccess = function(data) {};

/**
 * Override this method to handle file validation errors
 *
 * @param {string} error Error message from validation
 */
S3MultiUpload.prototype.onValidationError = function(error) {};
