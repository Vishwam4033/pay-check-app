// Screenshot storage: Google Drive when connected, otherwise on this device (IndexedDB).
(function () {
  'use strict';

  var ext = typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local ? chrome : null;
  // The extension signs in with a Desktop client and a 127.0.0.1 address that the background script catches.
  // The web app signs in with a Web client, and Google sends the browser back to the app's own address.
  var IS_EXT = !!(ext && ext.runtime && ext.runtime.id);
  var AUTH_KEY = 'paycheck_auth';
  var EXT_REDIRECT = 'http://127.0.0.1:53682/';
  function redirectUri() { return IS_EXT ? EXT_REDIRECT : location.origin + location.pathname.replace(/[^/]*$/, ''); }
  var SCOPE = 'https://www.googleapis.com/auth/drive.file';
  var FOLDER = 'Pay Check';
  var OLD_FOLDER = 'Pay Check screenshots';
  var SHOTS_FOLDER = 'Screenshots';

  /* ---------- small storage for sign-in details (not part of the CSV backup) ---------- */

  function getAuth() {
    return new Promise(function (resolve) {
      if (ext) {
        try { ext.storage.local.get(AUTH_KEY, function (r) { resolve((r && r[AUTH_KEY]) || {}); }); return; } catch (e) { /* fall through */ }
      }
      try { resolve(JSON.parse(localStorage.getItem(AUTH_KEY)) || {}); } catch (e) { resolve({}); }
    });
  }
  function setAuth(a) {
    return new Promise(function (resolve) {
      try { localStorage.setItem(AUTH_KEY, JSON.stringify(a)); } catch (e) { /* ignore */ }
      if (ext) {
        try { var o = {}; o[AUTH_KEY] = a; ext.storage.local.set(o, function () { resolve(a); }); return; } catch (e) { /* ignore */ }
      }
      resolve(a);
    });
  }

  /* ---------- Google sign-in (authorization code with PKCE) ---------- */

  function b64url(bytes) {
    var s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function randomString() {
    var a = new Uint8Array(32);
    crypto.getRandomValues(a);
    return b64url(a);
  }
  function sha256(str) {
    return crypto.subtle.digest('SHA-256', new TextEncoder().encode(str)).then(function (buf) {
      return b64url(new Uint8Array(buf));
    });
  }

  // Extension: opens Google sign-in in a new tab; the background script catches the redirect.
  // Web app: goes to Google in this window; Google comes back to this page with ?code=...
  function startSignIn() {
    return getAuth().then(function (a) {
      if (!a.clientId || !a.clientSecret) throw new Error('Enter the Client ID and Client secret first.');
      var verifier = randomString();
      var stateTok = randomString().slice(0, 16);
      return sha256(verifier).then(function (challenge) {
        a.pending = { verifier: verifier, state: stateTok, at: Date.now() };
        return setAuth(a).then(function () {
          var url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
            client_id: a.clientId,
            redirect_uri: redirectUri(),
            response_type: 'code',
            scope: SCOPE,
            code_challenge: challenge,
            code_challenge_method: 'S256',
            access_type: 'offline',
            prompt: 'consent',
            state: stateTok
          }).toString();
          if (IS_EXT && ext.tabs && ext.tabs.create) ext.tabs.create({ url: url });
          else location.assign(url);
          return url;
        });
      });
    });
  }

  // Finishes sign-in from the address Google sent back (used by the background script or a pasted link).
  function finishSignIn(returnedUrl) {
    var u;
    try { u = new URL(returnedUrl.trim()); } catch (e) { return Promise.reject(new Error('That is not a full web address.')); }
    var err = u.searchParams.get('error');
    if (err) return Promise.reject(new Error('Google said: ' + err));
    var code = u.searchParams.get('code');
    if (!code) return Promise.reject(new Error('No sign-in code in that address.'));
    return getAuth().then(function (a) {
      if (!a.pending) throw new Error('Tap Connect Google Drive again, then sign in.');
      if (u.searchParams.get('state') && u.searchParams.get('state') !== a.pending.state) throw new Error('That sign-in link is old. Tap Connect again.');
      return fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: a.clientId,
          client_secret: a.clientSecret,
          code: code,
          code_verifier: a.pending.verifier,
          redirect_uri: redirectUri(),
          grant_type: 'authorization_code'
        }).toString()
      }).catch(function (e) { throw netError('Google sign-in', e); }).then(function (r) { return r.json(); }).then(function (t) {
        if (!t.access_token) throw new Error('Google refused the sign-in: ' + (t.error_description || t.error || 'unknown error') + (IS_EXT ? '' : '. Check the Client ID and secret are from the "Web application" client, and that ' + redirectUri() + ' is an authorised redirect address.'));
        a.accessToken = t.access_token;
        a.expiry = Date.now() + (t.expires_in - 60) * 1000;
        if (t.refresh_token) a.refreshToken = t.refresh_token;
        delete a.pending;
        a.connectedAt = new Date().toISOString();
        return setAuth(a);
      });
    });
  }

  function token() {
    return getAuth().then(function (a) {
      if (!a.refreshToken && !a.accessToken) throw new Error('Google Drive is not connected.');
      if (a.accessToken && a.expiry > Date.now()) return a.accessToken;
      if (!a.refreshToken) throw new Error('Google Drive sign-in expired. Connect again.');
      return fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: a.clientId,
          client_secret: a.clientSecret,
          refresh_token: a.refreshToken,
          grant_type: 'refresh_token'
        }).toString()
      }).catch(function (e) { throw netError('Google sign-in refresh', e); }).then(function (r) { return r.json(); }).then(function (t) {
        if (!t.access_token) {
          if (t.error === 'invalid_grant') { delete a.refreshToken; delete a.accessToken; setAuth(a); }
          throw new Error('Google Drive sign-in expired. Connect again.');
        }
        a.accessToken = t.access_token;
        a.expiry = Date.now() + (t.expires_in - 60) * 1000;
        return setAuth(a).then(function () { return a.accessToken; });
      });
    });
  }

  var DRIVE = 'https://www.googleapis.com/drive/v3/files';
  var UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
  var FOLDER_MIME = 'application/vnd.google-apps.folder';
  var DATA_NAME = 'Pay Check data.csv';

  function netError(step, e) {
    return new Error(step + ' failed: could not reach Google (' + (e && e.message ? e.message : 'network error') + '). Check the internet connection.');
  }

  // step: short words for the error message, e.g. "Upload".
  function api(path, opts, step) {
    opts = opts || {};
    step = step || 'Google Drive';
    return token().then(function (tk) {
      var headers = Object.assign({ Authorization: 'Bearer ' + tk }, opts.headers || {});
      return fetch(path, Object.assign({}, opts, { headers: headers })).catch(function (e) { throw netError(step, e); });
    }).then(function (r) {
      if (!r.ok && r.status !== 404) {
        return r.text().then(function (t) {
          var msg = t;
          try { var j = JSON.parse(t); msg = (j.error && (j.error.message || j.error)) || t; } catch (e) { /* plain text */ }
          throw new Error(step + ' failed (' + r.status + '): ' + String(msg).slice(0, 180));
        });
      }
      return r;
    });
  }

  function isConnected() {
    return getAuth().then(function (a) { return !!(a.refreshToken || (a.accessToken && a.expiry > Date.now())); });
  }

  function disconnect() {
    return getAuth().then(function (a) {
      var tk = a.refreshToken || a.accessToken;
      delete a.refreshToken; delete a.accessToken; delete a.expiry; delete a.folderId; delete a.pending;
      delete a.dataId; delete a.dataModified;
      return setAuth(a).then(function () {
        if (tk) fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(tk), { method: 'POST' }).catch(function () {});
      });
    });
  }

  function q(s) { return encodeURIComponent(s); }

  function listFiles(query, fields) {
    return api(DRIVE + '?q=' + q(query) + '&orderBy=createdTime&pageSize=1000&spaces=drive&fields=' + q('files(' + (fields || 'id,name,createdTime,modifiedTime') + ')'), null, 'Finding files')
      .then(function (r) { return r.json(); }).then(function (j) { return j.files || []; });
  }

  // One shared folder for every device. If an older version made a second folder,
  // move its files into the first one and remove the empty copy.
  var folderPromise = null;
  function folderId() {
    if (folderPromise) return folderPromise;
    folderPromise = listFiles("(name = '" + FOLDER + "' or name = '" + OLD_FOLDER + "') and mimeType = '" + FOLDER_MIME + "' and trashed = false").then(function (folders) {
      // Prefer the folder already called "Pay Check"; an older version called it "Pay Check screenshots".
      folders.sort(function (a, b) { return (a.name === FOLDER ? 0 : 1) - (b.name === FOLDER ? 0 : 1) || (a.createdTime < b.createdTime ? -1 : 1); });
      if (!folders.length) {
        return api(DRIVE + '?fields=id', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: FOLDER, mimeType: FOLDER_MIME })
        }, 'Creating the folder').then(function (r) { return r.json(); }).then(function (f) { return f.id; });
      }
      var main = folders[0].id;
      var extras = folders.slice(1);
      var renameP = folders[0].name === FOLDER ? Promise.resolve() :
        api(DRIVE + '/' + main + '?fields=id', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: FOLDER }) }, 'Renaming the folder');
      return extras.reduce(function (p, ex) {
        return p.then(function () {
          return listFiles("'" + ex.id + "' in parents and trashed = false").then(function (files) {
            return files.reduce(function (p2, f) {
              return p2.then(function () {
                return api(DRIVE + '/' + f.id + '?addParents=' + main + '&removeParents=' + ex.id + '&fields=id', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}' }, 'Moving files');
              });
            }, Promise.resolve());
          }).then(function () {
            return api(DRIVE + '/' + ex.id, { method: 'DELETE' }, 'Removing the extra folder');
          });
        });
      }, renameP).then(function () { return main; });
    }).then(function (id) {
      return getAuth().then(function (a) { a.folderId = id; return setAuth(a); }).then(function () { return id; });
    }).catch(function (e) { folderPromise = null; throw e; });
    return folderPromise;
  }

  function toBytes(blob) {
    if (blob.arrayBuffer) return blob.arrayBuffer();
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(fr.error || new Error('Could not read the picture.')); };
      fr.readAsArrayBuffer(blob);
    });
  }

  // Two simple steps instead of one multipart request (more reliable in Safari and Orion):
  // 1) create the file entry, 2) send the bytes.
  function driveUpload(name, blob, mime, existingId, parentP) {
    mime = mime || blob.type || 'application/octet-stream';
    var idP = existingId ? Promise.resolve(existingId) : (parentP || folderId()).then(function (fid) {
      return api(DRIVE + '?fields=id', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name, parents: [fid], mimeType: mime })
      }, 'Creating the file').then(function (r) { return r.json(); }).then(function (f) { return f.id; });
    });
    return Promise.all([idP, toBytes(blob)]).then(function (res) {
      var id = res[0];
      return api(UPLOAD + '/' + id + '?uploadType=media&fields=id,name,modifiedTime', {
        method: 'PATCH',
        headers: { 'Content-Type': mime },
        body: res[1]
      }, 'Upload').then(function (r) {
        if (r.status === 404) throw new Error('Upload failed: the file is no longer in Drive.');
        return r.json();
      });
    });
  }

  /* ---------- Screenshots subfolder ---------- */

  var shotsPromise = null;
  function shotsFolderId() {
    if (shotsPromise) return shotsPromise;
    shotsPromise = folderId().then(function (main) {
      return listFiles("'" + main + "' in parents and name = '" + SHOTS_FOLDER + "' and mimeType = '" + FOLDER_MIME + "' and trashed = false").then(function (found) {
        if (found.length) return found[0].id;
        return api(DRIVE + '?fields=id', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: SHOTS_FOLDER, mimeType: FOLDER_MIME, parents: [main] })
        }, 'Creating the Screenshots folder').then(function (r) { return r.json(); }).then(function (f) { return f.id; });
      }).then(function (sid) {
        // Move pictures saved by older versions out of the main folder.
        return listFiles("'" + main + "' in parents and mimeType contains 'image/' and trashed = false").then(function (imgs) {
          return imgs.reduce(function (p, f) {
            return p.then(function () {
              return api(DRIVE + '/' + f.id + '?addParents=' + sid + '&removeParents=' + main + '&fields=id', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}' }, 'Moving screenshots');
            });
          }, Promise.resolve());
        }).then(function () { return sid; });
      });
    }).catch(function (e) { shotsPromise = null; throw e; });
    return shotsPromise;
  }

  /* ---------- data files (CSV) in the main folder ---------- */

  // { 'Punches.csv': { id, modifiedTime }, ... } for the files in the Pay Check folder.
  function listFolder() {
    return folderId().then(function (fid) {
      return listFiles("'" + fid + "' in parents and mimeType != '" + FOLDER_MIME + "' and trashed = false");
    }).then(function (files) {
      var map = {};
      files.forEach(function (f) {
        if (!map[f.name] || map[f.name].modifiedTime < f.modifiedTime) map[f.name] = { id: f.id, modifiedTime: f.modifiedTime };
      });
      return map;
    });
  }

  function readFile(id) {
    return api(DRIVE + '/' + id + '?alt=media', null, 'Loading data').then(function (r) {
      if (r.status === 404) return null;
      return r.text();
    }).then(function (t) { return t == null ? null : t.replace(/^\uFEFF/, ''); });
  }

  // Returns { id, modifiedTime } of the saved file.
  function writeFile(name, text, id) {
    var blob = new Blob(['\uFEFF' + text], { type: 'text/csv' });
    return driveUpload(name, blob, 'text/csv', id).catch(function (e) {
      if (id && /no longer in Drive|404/.test(e.message)) return driveUpload(name, blob, 'text/csv');
      throw e;
    });
  }

  function renameFile(id, name) {
    return api(DRIVE + '/' + id + '?fields=id', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name }) }, 'Renaming a file');
  }

  /* ---------- the folder tree under "Pay Check" ---------- */

  // Lists everything the app made, in one go, as paths inside the Pay Check folder:
  // { files: { '1-Contract-1-1-2025/2026-27/Pay.csv': { id, modifiedTime } }, folders: { '1-Contract-1-1-2025': id } }
  function listTree() {
    return folderId().then(function (root) {
      var all = [];
      function page(token) {
        var url = DRIVE + '?q=' + q('trashed = false') + '&pageSize=1000&spaces=drive&fields=' + q('nextPageToken,files(id,name,mimeType,parents,modifiedTime)') + (token ? '&pageToken=' + q(token) : '');
        return api(url, null, 'Listing files').then(function (r) { return r.json(); }).then(function (j) {
          all = all.concat(j.files || []);
          if (j.nextPageToken) return page(j.nextPageToken);
        });
      }
      return page().then(function () {
        var byId = {};
        all.forEach(function (f) { byId[f.id] = f; });
        var memo = {};
        function pathOf(f, depth) {
          if (memo[f.id] !== undefined) return memo[f.id];
          if (depth > 8) return (memo[f.id] = null);
          var par = (f.parents || [])[0];
          if (par === root) return (memo[f.id] = f.name);
          var pf = byId[par];
          if (!pf) return (memo[f.id] = null);
          var pp = pathOf(pf, depth + 1);
          return (memo[f.id] = pp == null ? null : pp + '/' + f.name);
        }
        var out = { files: {}, folders: {}, root: root, loose: [] };
        all.forEach(function (f) {
          var p = pathOf(f, 0);
          // Pictures the app saved outside the Pay Check folder (for example in My Drive)
          if (p == null) { if (/^image\//.test(f.mimeType || '')) out.loose.push({ id: f.id, name: f.name, parent: (f.parents || [])[0] }); return; }
          if (f.mimeType === FOLDER_MIME) out.folders[p] = f.id;
          else if (!out.files[p] || out.files[p].modifiedTime < f.modifiedTime) out.files[p] = { id: f.id, modifiedTime: f.modifiedTime, mimeType: f.mimeType, parent: (f.parents || [])[0] };
        });
        return out;
      });
    });
  }

  // Makes sure every folder on the way to a path exists. tree.folders is updated as folders are made.
  function ensureFolder(tree, dir) {
    if (!dir) return Promise.resolve(tree.root);
    if (tree.folders[dir]) return Promise.resolve(tree.folders[dir]);
    var cut = dir.lastIndexOf('/');
    var parentDir = cut < 0 ? '' : dir.slice(0, cut), name = dir.slice(cut + 1);
    return ensureFolder(tree, parentDir).then(function (pid) {
      if (tree.folders[dir]) return tree.folders[dir];
      return api(DRIVE + '?fields=id', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name, mimeType: FOLDER_MIME, parents: [pid] })
      }, 'Creating the folder ' + name).then(function (r) { return r.json(); }).then(function (f) { tree.folders[dir] = f.id; return f.id; });
    });
  }

  // Saves text at a path, making folders as needed. Returns { id, modifiedTime }.
  function writeAt(tree, path, text) {
    var blob = new Blob(['\uFEFF' + text], { type: 'text/csv' });
    var cut = path.lastIndexOf('/');
    var dir = cut < 0 ? '' : path.slice(0, cut), name = path.slice(cut + 1);
    var existing = tree.files[path] && tree.files[path].id;
    return driveUpload(name, blob, 'text/csv', existing, ensureFolder(tree, dir)).catch(function (e) {
      if (existing && /no longer in Drive|404/.test(e.message)) return driveUpload(name, blob, 'text/csv', null, ensureFolder(tree, dir));
      throw e;
    });
  }

  // Moves a file or folder to the Drive bin (it can be restored from there for 30 days).
  function trash(id) {
    return api(DRIVE + '/' + id + '?fields=id', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) }, 'Moving an old file to the bin');
  }

  function moveTo(id, fromParent, toParent) {
    return api(DRIVE + '/' + id + '?addParents=' + toParent + '&removeParents=' + fromParent + '&fields=id', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}' }, 'Moving a file');
  }

  /* ---------- shared data file (CSV) ---------- */

  // Returns { id, modifiedTime } or null when there is no data file yet.
  function dataInfo() {
    return folderId().then(function (fid) {
      return listFiles("'" + fid + "' in parents and name = '" + DATA_NAME + "' and trashed = false");
    }).then(function (files) {
      if (!files.length) return null;
      // Newest wins if there are copies
      files.sort(function (a, b) { return a.modifiedTime < b.modifiedTime ? 1 : -1; });
      return { id: files[0].id, modifiedTime: files[0].modifiedTime };
    });
  }

  function readData(id) {
    return api(DRIVE + '/' + id + '?alt=media', null, 'Loading data').then(function (r) {
      if (r.status === 404) return null;
      return r.text();
    });
  }

  function writeData(text, id) {
    var blob = new Blob(['﻿' + text], { type: 'text/csv' });
    return driveUpload(DATA_NAME, blob, 'text/csv', id).catch(function (e) {
      if (id && /no longer in Drive|404/.test(e.message)) return driveUpload(DATA_NAME, blob, 'text/csv');
      throw e;
    });
  }

  // Runs each Drive step and reports which one fails.
  function testDrive() {
    var steps = [];
    function step(name, fn) { return fn().then(function (v) { steps.push('OK: ' + name); return v; }, function (e) { steps.push('FAILED: ' + name + '. ' + e.message); throw e; }); }
    return step('Sign-in', token)
      .then(function () { return step('Find or create the folder', folderId); })
      .then(function () { return step('Upload a test file', function () { return driveUpload('test.txt', new Blob(['Pay Check test'], { type: 'text/plain' }), 'text/plain'); }); })
      .then(function (f) { return step('Delete the test file', function () { return api(DRIVE + '/' + f.id, { method: 'DELETE' }, 'Delete'); }); })
      .then(function () { return steps; }, function () { return steps; });
  }

  /* ---------- on-device storage ---------- */

  var dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise(function (resolve, reject) {
      var req = indexedDB.open('paycheck_shots', 1);
      req.onupgradeneeded = function () { req.result.createObjectStore('shots'); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { dbp = null; reject(req.error || new Error('Device storage is not available.')); };
    });
    return dbp;
  }
  function idb(mode, fn) {
    return db().then(function (d) {
      return new Promise(function (resolve, reject) {
        var tx = d.transaction('shots', mode);
        var res;
        var req = fn(tx.objectStore('shots'));
        if (req) req.onsuccess = function () { res = req.result; };
        tx.oncomplete = function () { resolve(res); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  /* ---------- public: save, view, delete ---------- */

  function ext_(type) { return /png/.test(type) ? 'png' : /jpe?g/.test(type) ? 'jpg' : /heic/.test(type) ? 'heic' : 'img'; }

  function save(date, blob, deviceOnly) {
    var name = date + ' punches.' + ext_(blob.type);
    return (deviceOnly ? Promise.resolve(false) : isConnected()).then(function (on) {
      if (on) {
        return driveUpload(name, blob, null, null, shotsFolderId()).then(function (f) { return { where: 'drive', id: f.id, name: name }; });
      }
      var key = date + '_' + Date.now();
      return idb('readwrite', function (s) { return s.put(blob, key); }).then(function () {
        return { where: 'device', id: key, name: name };
      });
    });
  }

  function view(ref) {
    if (!ref) return Promise.reject(new Error('No screenshot.'));
    if (ref.where === 'drive') {
      return api(DRIVE + '/' + ref.id + '?alt=media', null, 'Loading the screenshot').then(function (r) {
        if (r.status === 404) throw new Error('This screenshot is no longer in Drive.');
        return r.blob();
      }).then(function (b) { return URL.createObjectURL(b); });
    }
    return idb('readonly', function (s) { return s.get(ref.id); }).then(function (b) {
      if (!b) throw new Error('This screenshot is no longer on this device.');
      return URL.createObjectURL(b);
    });
  }

  function remove(ref) {
    if (!ref) return Promise.resolve();
    if (ref.where === 'drive') {
      return api(DRIVE + '/' + ref.id, { method: 'DELETE' }, 'Deleting the screenshot').then(function () {});
    }
    return idb('readwrite', function (s) { return s.delete(ref.id); }).then(function () {});
  }

  function uploadText(name, text, mime) {
    return driveUpload(name, new Blob([text], { type: mime }), mime);
  }

  window.Shots = {
    REDIRECT: redirectUri(), redirectUri: redirectUri, isExtension: IS_EXT,
    getAuth: getAuth, setAuth: setAuth,
    startSignIn: startSignIn, finishSignIn: finishSignIn,
    isConnected: isConnected, disconnect: disconnect, folderId: folderId,
    dataInfo: dataInfo, readData: readData, writeData: writeData, testDrive: testDrive,
    listFolder: listFolder, readFile: readFile, writeFile: writeFile, renameFile: renameFile, shotsFolderId: shotsFolderId,
    listTree: listTree, ensureFolder: ensureFolder, writeAt: writeAt, trash: trash, moveTo: moveTo,
    save: save, view: view, remove: remove, uploadText: uploadText
  };
})();
