/** Azure Blob SAS uploads need this header; S3 presigned URLs must not get it. */
export const applyStorageUploadHeaders = (xhr: XMLHttpRequest, uploadUrl: string, file: File) => {
  xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
  try {
    const url = new URL(uploadUrl);
    if (url.hostname.endsWith('.blob.core.windows.net') || url.searchParams.get('sr') === 'b') {
      xhr.setRequestHeader('x-ms-blob-type', 'BlockBlob');
    }
  } catch {
    // Relative or malformed URL: leave the default headers.
  }
};
