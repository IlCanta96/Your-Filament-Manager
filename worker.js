// ============================================================================
// ELEGOO CENTAURI CARBON 2 — MULTI-USER CLOUDFLARE WORKER + CRON 24/7
// Supports any Elegoo Cloud account (RSA + AES-256-CBC Login & Token Login)
// ============================================================================

// ============================================================================
// CRYPTO HELPERS FOR ELEGOO CLOUD LOGIN (RSA PKCS#1 v1.5 + AES-256-CBC)
// ============================================================================
function randomString(chars, length) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) {
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function aesEncryptBase64(plainText, keyStr, ivStr) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(keyStr),
    { name: "AES-CBC" },
    false,
    ["encrypt"]
  );
  const cipherBuf = await crypto.subtle.encrypt(
    { name: "AES-CBC", iv: enc.encode(ivStr) },
    key,
    enc.encode(plainText)
  );
  return bytesToBase64(new Uint8Array(cipherBuf));
}

function readAsn1Length(der, idxObj) {
  const b = der[idxObj.idx++];
  if ((b & 0x80) === 0) return b;
  const numBytes = b & 0x7f;
  let len = 0;
  for (let i = 0; i < numBytes; i++) {
    len = (len << 8) | der[idxObj.idx++];
  }
  return len;
}

function parseSpkiPublicKey(spkiBase64) {
  const cleaned = spkiBase64
    .replace(/-----BEGIN PUBLIC KEY-----/g, "")
    .replace(/-----END PUBLIC KEY-----/g, "")
    .replace(/\s+/g, "");
  const der = base64ToBytes(cleaned);
  const p = { idx: 0 };

  if (der[p.idx++] !== 0x30) throw new Error("Invalid SPKI outer SEQUENCE");
  readAsn1Length(der, p);

  if (der[p.idx++] !== 0x30) throw new Error("Invalid AlgorithmIdentifier");
  const algLen = readAsn1Length(der, p);
  p.idx += algLen;

  if (der[p.idx++] !== 0x03) throw new Error("Invalid BIT STRING");
  readAsn1Length(der, p);
  p.idx += 1; // skip unused bits byte

  if (der[p.idx++] !== 0x30) throw new Error("Invalid RSAPublicKey SEQUENCE");
  readAsn1Length(der, p);

  if (der[p.idx++] !== 0x02) throw new Error("Invalid Modulus INTEGER");
  let modLen = readAsn1Length(der, p);
  if (der[p.idx] === 0x00) {
    p.idx += 1;
    modLen -= 1;
  }
  const modulusBytes = der.slice(p.idx, p.idx + modLen);
  p.idx += modLen;

  if (der[p.idx++] !== 0x02) throw new Error("Invalid Exponent INTEGER");
  let expLen = readAsn1Length(der, p);
  if (der[p.idx] === 0x00) {
    p.idx += 1;
    expLen -= 1;
  }
  const exponentBytes = der.slice(p.idx, p.idx + expLen);

  return { modulusBytes, exponentBytes };
}

function bytesToBigInt(bytes) {
  let hex = "0x";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return BigInt(hex);
}

function modPow(base, exp, mod) {
  let result = 1n;
  let b = base % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    e >>= 1n;
    b = (b * b) % mod;
  }
  return result;
}

function rsaEncryptSpkiBase64(plainText, spkiBase64) {
  const { modulusBytes, exponentBytes } = parseSpkiPublicKey(spkiBase64);
  const k = modulusBytes.length;
  const msgBytes = new TextEncoder().encode(plainText);
  if (msgBytes.length > k - 11) {
    throw new Error("Message too long for RSA PKCS#1 v1.5");
  }

  const em = new Uint8Array(k);
  em[0] = 0x00;
  em[1] = 0x02;
  const psLen = k - msgBytes.length - 3;
  const rnd = new Uint8Array(psLen);
  crypto.getRandomValues(rnd);
  for (let i = 0; i < psLen; i++) {
    em[2 + i] = rnd[i] === 0 ? 1 : rnd[i];
  }
  em[2 + psLen] = 0x00;
  em.set(msgBytes, 3 + psLen);

  const m = bytesToBigInt(em);
  const n = bytesToBigInt(modulusBytes);
  const e = bytesToBigInt(exponentBytes);
  const c = modPow(m, e, n);

  const cHex = c.toString(16).padStart(k * 2, "0");
  const out = new Uint8Array(k);
  for (let i = 0; i < k; i++) {
    out[i] = parseInt(cHex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytesToBase64(out);
}

function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex) {
  const clean = String(hex || "").trim();
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function constantTimeEqualHex(hexA, hexB) {
  const a = hexToBytes(hexA);
  const b = hexToBytes(hexB);
  if (a.length === 0 || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function hashPasswordPBKDF2(password, existingSaltHex = "") {
  const enc = new TextEncoder();
  const saltBytes = existingSaltHex
    ? hexToBytes(existingSaltHex)
    : crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    enc.encode(String(password || "")),
    { name: "PBKDF2" },
    false,
    ["deriveBits"]
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: saltBytes,
      iterations: 100000,
      hash: "SHA-256"
    },
    keyMaterial,
    256
  );
  return {
    saltHex: bytesToHex(saltBytes),
    hashHex: bytesToHex(new Uint8Array(derivedBits))
  };
}

async function verifyPasswordPBKDF2(password, saltHex, expectedHashHex) {
  if (!password || !saltHex || !expectedHashHex) return false;
  const { hashHex } = await hashPasswordPBKDF2(password, saltHex);
  return constantTimeEqualHex(hashHex, expectedHashHex);
}

// ============================================================================
// MULTI-USER STORAGE IN CLOUDFLARE DURABLE OBJECT
// ============================================================================
function normalizeAccountKey(raw) {
  return String(raw || "").trim().toLowerCase();
}

function resolveCanonicalAccountKey(accountKey, body) {
  const email = normalizeAccountKey(body?.auth?.user?.email || body?.auth?.email || "");
  if (email && email !== "token cloud") return email;
  const uid = normalizeAccountKey(body?.auth?.user?.id || "");
  if (uid) return uid;
  const paramKey = normalizeAccountKey(accountKey);
  if (paramKey && paramKey !== "token cloud") return paramKey;
  return normalizeAccountKey(body?.auth?.token || "");
}

export class FilamentStore {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const accountKey = normalizeAccountKey(url.searchParams.get("account") || "");

    if (request.method === "GET" && url.pathname === "/accounts") {
      const list = (await this.ctx.storage.get("accounts_list")) || [];
      return Response.json({ accounts: list });
    }

    if (request.method === "GET" && url.pathname === "/state") {
      if (!accountKey) {
        return Response.json({ empty: true });
      }
      let data = await this.ctx.storage.get("user:" + accountKey);
      if (!data) {
        return Response.json({ empty: true });
      }
      const canonicalKey = resolveCanonicalAccountKey(accountKey, data);
      if (canonicalKey && canonicalKey !== accountKey) {
        const canonicalData = await this.ctx.storage.get("user:" + canonicalKey);
        if (canonicalData && (canonicalData.updatedAt || 0) >= (data.updatedAt || 0)) {
          data = canonicalData;
        }
      }
      return Response.json(data);
    }

    if (request.method === "POST" && url.pathname === "/state") {
      const body = await request.json();
      const resolvedKey = resolveCanonicalAccountKey(accountKey, body);
      if (!resolvedKey) {
        return Response.json({ ok: false, error: "Missing account key" }, { status: 400 });
      }

      let currentStored = await this.ctx.storage.get("user:" + resolvedKey);
      if (!currentStored && accountKey && accountKey !== resolvedKey) {
        currentStored = await this.ctx.storage.get("user:" + accountKey);
      }

      // If this is a background cron save, only override spool weights if the user
      // manually edited a spool AFTER this sync started (server updatedAt changed and version/edit timestamp increased)
      if (body.isBackgroundSync) {
        const baseUpdatedAt = Number(body.baseUpdatedAt || 0);
        const newlyDeductedBySpool = body.newlyDeductedBySpool || {};
        const storedChangedDuringSync = currentStored && Number(currentStored.updatedAt || 0) !== baseUpdatedAt;

        if (currentStored) {
          body.purgeSettings = mergePurgeSettings(currentStored.purgeSettings, body.purgeSettings);
          const curObs = currentStored.lastObservedTrayState;
          const bodyObs = body.lastObservedTrayState;
          if (curObs && (!bodyObs || Number(curObs.observedAt || 0) > Number(bodyObs.observedAt || 0))) {
            body.lastObservedTrayState = curObs;
          }
          body.lastPrinterBootAt = Math.max(Number(currentStored.lastPrinterBootAt || 0), Number(body.lastPrinterBootAt || 0));
          body.layerProfiles = mergeLayerProfiles(body.layerProfiles, currentStored.layerProfiles);
        }

        if (storedChangedDuringSync && Array.isArray(currentStored.spools) && Array.isArray(body.spools)) {
          for (const storedSpool of currentStored.spools) {
            if (storedSpool && storedSpool.userEdited) {
              const target = body.spools.find(
                s => s.id === storedSpool.id || (Number(s.slot) > 0 && Number(s.slot) === Number(storedSpool.slot))
              );
              const storedVer = Number(storedSpool.userEditVersion || storedSpool.userEditedAt || 0);
              const targetVer = target ? Number(target.userEditVersion || target.userEditedAt || 0) : 0;
              if (target && storedVer > targetVer) {
                const newlyDeducted = Number(newlyDeductedBySpool[target.id] || 0);
                target.name = storedSpool.name;
                target.material = storedSpool.material;
                target.color = storedSpool.color;
                target.initialWeight = storedSpool.initialWeight;
                target.remainingWeight = Math.max(0, round2(Number(storedSpool.remainingWeight || 0) - newlyDeducted));
                target.manualRemainingWeight = storedSpool.manualRemainingWeight;
                target.userEdited = true;
                target.userEditedAt = storedSpool.userEditedAt;
                if (storedSpool.userEditVersion !== undefined) {
                  target.userEditVersion = storedSpool.userEditVersion;
                }
              }
            }
          }
        }

        // Preserve any manual prints added by the user during the cron sync window
        if (currentStored && Array.isArray(currentStored.prints) && Array.isArray(body.prints)) {
          for (const sp of currentStored.prints) {
            if (!sp) continue;
            const existing = body.prints.find(p => printsMatchSameSession(p, sp));
            if (!existing && (sp.timestamp || 0) > baseUpdatedAt) {
              body.prints.unshift(sp);
            } else if (existing && (
              (sp.userEditedPrint && !existing.userEditedPrint) ||
              (sp.exactSlicerBreakdown && !existing.exactSlicerBreakdown && !existing.userEditedPrint)
            )) {
              const oldUsages = existing.gramsDeducted ? getPrintSpoolUsages(existing) : [];
              Object.assign(existing, {
                status: sp.status,
                progressPct: sp.progressPct,
                actualGrams: sp.actualGrams,
                totalEstimatedGrams: sp.totalEstimatedGrams,
                spoolId: sp.spoolId,
                spoolManuallyEdited: sp.spoolManuallyEdited,
                userEditedPrint: Boolean(existing.userEditedPrint || sp.userEditedPrint),
                userEditedAt: sp.userEditedAt || existing.userEditedAt
              });
              if (existing.exactSlicerBreakdown || sp.exactSlicerBreakdown) {
                existing.exactSlicerBreakdown = true;
              }
              if (Array.isArray(sp.spoolUsages) && sp.spoolUsages.length > 0) {
                existing.spoolUsages = structuredClone(sp.spoolUsages);
              } else {
                delete existing.spoolUsages;
              }
              const newUsages = getPrintSpoolUsages(existing);
              if (Array.isArray(body.spools)) {
                adjustSpoolsForPrintUsages(body.spools, oldUsages, +1, { respectUserEditedAt: true, printTimestamp: sp.timestamp });
                adjustSpoolsForPrintUsages(body.spools, newUsages, -1, { respectUserEditedAt: true, printTimestamp: sp.timestamp });
              }
            }
          }
        }

        delete body.isBackgroundSync;
        delete body.baseUpdatedAt;
        delete body.newlyDeductedBySpool;
      } else {
        // Browser save: merge any cloud prints synced in the background while the browser tab had older data
        const baseUpdatedAt = Number(body.baseUpdatedAt || 0);
        if (currentStored) {
          body.purgeSettings = mergePurgeSettings(body.purgeSettings, currentStored.purgeSettings);
          const curObs = currentStored.lastObservedTrayState;
          const bodyObs = body.lastObservedTrayState;
          if (curObs && (!bodyObs || Number(curObs.observedAt || 0) > Number(bodyObs.observedAt || 0))) {
            body.lastObservedTrayState = curObs;
          }
          body.lastPrinterBootAt = Math.max(Number(currentStored.lastPrinterBootAt || 0), Number(body.lastPrinterBootAt || 0));
          body.layerProfiles = mergeLayerProfiles(body.layerProfiles, currentStored.layerProfiles);
          if (currentStored.fileMetaCache && typeof currentStored.fileMetaCache === "object") {
            const mergedMeta = { ...currentStored.fileMetaCache, ...(body.fileMetaCache || {}) };
            for (const [k, oldEntry] of Object.entries(currentStored.fileMetaCache)) {
              if (oldEntry && Array.isArray(oldEntry.filamentBreakdown) && oldEntry.filamentBreakdown.length > 0) {
                const cur = mergedMeta[k];
                if (cur && (!Array.isArray(cur.filamentBreakdown) || cur.filamentBreakdown.length === 0)) {
                  mergedMeta[k] = {
                    ...cur,
                    filamentBreakdown: oldEntry.filamentBreakdown,
                    ...(oldEntry.slicerUploadedAtMs ? { slicerUploadedAtMs: oldEntry.slicerUploadedAtMs } : {})
                  };
                }
              }
            }
            body.fileMetaCache = mergedMeta;
          }
          if (currentStored.liveSnapshotsByFile && typeof currentStored.liveSnapshotsByFile === "object") {
            body.liveSnapshotsByFile = { ...currentStored.liveSnapshotsByFile, ...(body.liveSnapshotsByFile || {}) };
          }
          const manualDeleted = new Set([
            ...(Array.isArray(currentStored.manuallyDeletedTaskIds) ? currentStored.manuallyDeletedTaskIds.map(String) : []),
            ...(Array.isArray(body.manuallyDeletedTaskIds) ? body.manuallyDeletedTaskIds.map(String) : [])
          ]);
          body.manuallyDeletedTaskIds = Array.from(manualDeleted);

          const storedHasUserEditedSpools = Array.isArray(currentStored.spools) && currentStored.spools.some(
            s => s && s.userEdited
          );
          const storedHasCustomizedSpools = Array.isArray(currentStored.spools) && currentStored.spools.some(
            s => s && (
              s.userEdited ||
              !s.slot ||
              Number(s.slot) === 0 ||
              Number(s.initialWeight || 1000) !== 1000 ||
              Number(s.remainingWeight ?? 1000) < Number(s.initialWeight || 1000)
            )
          );
          const bodyHasCustomizedSpools = Array.isArray(body.spools) && body.spools.some(
            s => s && s.userEdited
          );
          const bodyLooksLikeFreshReset =
            !bodyHasCustomizedSpools && (
              (storedHasUserEditedSpools && !body._allowReplaceSpools) ||
              (storedHasCustomizedSpools && (
                baseUpdatedAt === 0 ||
                (Array.isArray(currentStored.prints) && currentStored.prints.length > 0 && (!Array.isArray(body.prints) || body.prints.length === 0))
              ))
            );

          if (bodyLooksLikeFreshReset) {
            body.spools = structuredClone(currentStored.spools);
          }

          if (Array.isArray(currentStored.prints) && Array.isArray(body.prints)) {
            const clientHadOlderState = baseUpdatedAt > 0 && baseUpdatedAt < Number(currentStored.updatedAt || 0);
            const shouldMergeStoredPrints = bodyLooksLikeFreshReset || clientHadOlderState;
            for (const sp of currentStored.prints) {
              if (!sp) continue;
              const isPurge = sp.entryType === "purge";
              if (!isPurge && (!sp.cloudTaskId || String(sp.cloudTaskId).startsWith("manual-"))) continue;
              if (sp.cloudTaskId && manualDeleted.has(String(sp.cloudTaskId))) continue;
              if (sp.snapshotTaskId && manualDeleted.has(String(sp.snapshotTaskId))) continue;
              const existingInBody = body.prints.find(p => printsMatchSameSession(p, sp));
              if (!existingInBody && shouldMergeStoredPrints) {
                body.prints.unshift(sp);
                if (!bodyLooksLikeFreshReset && sp.gramsDeducted && Array.isArray(body.spools)) {
                  adjustSpoolsForPrintUsages(body.spools, getPrintSpoolUsages(sp), -1, { respectUserEditedAt: true, printTimestamp: sp.timestamp });
                }
              } else if (
                existingInBody &&
                !isPurge &&
                clientHadOlderState &&
                !existingInBody.userEditedPrint &&
                !isSyntheticTaskId(sp.cloudTaskId) &&
                isSyntheticTaskId(existingInBody.cloudTaskId)
              ) {
                const oldUsages = existingInBody.gramsDeducted ? getPrintSpoolUsages(existingInBody) : [];
                existingInBody.snapshotTaskId = sp.snapshotTaskId || existingInBody.cloudTaskId;
                existingInBody.cloudTaskId = sp.cloudTaskId;
                existingInBody.taskUuid = sp.taskUuid || existingInBody.taskUuid;
                existingInBody.status = sp.status;
                existingInBody.progressPct = sp.progressPct;
                existingInBody.actualGrams = sp.actualGrams;
                existingInBody.totalEstimatedGrams = sp.totalEstimatedGrams ?? existingInBody.totalEstimatedGrams;
                existingInBody.timestamp = sp.timestamp || existingInBody.timestamp;
                if (Array.isArray(sp.spoolUsages) && sp.spoolUsages.length > 0) {
                  existingInBody.spoolId = sp.spoolId || existingInBody.spoolId;
                  existingInBody.spoolUsages = structuredClone(sp.spoolUsages);
                } else if (sp.spoolId && !existingInBody.spoolManuallyEdited) {
                  existingInBody.spoolId = sp.spoolId;
                  delete existingInBody.spoolUsages;
                }
                if (Array.isArray(body.spools)) {
                  adjustSpoolsForPrintUsages(body.spools, oldUsages, +1, { respectUserEditedAt: true, printTimestamp: sp.timestamp });
                  adjustSpoolsForPrintUsages(body.spools, getPrintSpoolUsages(existingInBody), -1, { respectUserEditedAt: true, printTimestamp: sp.timestamp });
                }
              }
            }
          }
        }
        delete body.baseUpdatedAt;
        delete body.newlyDeductedBySpool;
      }

      // Preserve server-only password verifier, refreshToken, fileRecoveryBaselineMs & subscription metadata across saves
      if (currentStored?.auth) {
        body.auth = body.auth || {};
        if (currentStored.auth.passwordHash && !body.auth.passwordHash) {
          body.auth.passwordHash = currentStored.auth.passwordHash;
        }
        if (currentStored.auth.passwordSalt && !body.auth.passwordSalt) {
          body.auth.passwordSalt = currentStored.auth.passwordSalt;
        }
        if (currentStored.auth.refreshToken && !body.auth.refreshToken && (!body.auth.token || body.auth.token === currentStored.auth.token)) {
          body.auth.refreshToken = currentStored.auth.refreshToken;
        }
      }
      if (Number(currentStored?.fileRecoveryBaselineMs || 0) > 0) {
        body.fileRecoveryBaselineMs = Number(body.fileRecoveryBaselineMs || 0) > 0
          ? Math.min(Number(body.fileRecoveryBaselineMs), Number(currentStored.fileRecoveryBaselineMs))
          : Number(currentStored.fileRecoveryBaselineMs);
      }
      if (!body.subscription) {
        body.subscription = currentStored?.subscription || { tier: "free", active: true };
      }

      delete body._allowReplaceSpools;

      // Stamp monotonic server-side timestamp so concurrent saves are always distinguishable even within 1ms or under client clock skew
      body.updatedAt = Math.max(Date.now(), Number(currentStored?.updatedAt || 0) + 1);
      body.accountKey = resolvedKey;
      await this.ctx.storage.put("user:" + resolvedKey, body);

      const aliasKeys = new Set();
      const emailAlias = normalizeAccountKey(body?.auth?.user?.email || body?.auth?.email || "");
      if (emailAlias && emailAlias !== "token cloud" && emailAlias !== resolvedKey) aliasKeys.add(emailAlias);

      const uid = normalizeAccountKey(body?.auth?.user?.id || "");
      if (uid && uid !== resolvedKey) aliasKeys.add(uid);

      const tok = normalizeAccountKey(body?.auth?.token || "");
      if (tok && tok !== resolvedKey) aliasKeys.add(tok);

      if (accountKey && accountKey !== "token cloud" && accountKey !== resolvedKey) {
        aliasKeys.add(accountKey);
      }

      for (const alias of aliasKeys) {
        await this.ctx.storage.put("user:" + alias, body);
      }

      if (Array.isArray(body.validTokens)) {
        for (const vt of body.validTokens) {
          const normVt = normalizeAccountKey(vt);
          if (normVt && normVt !== resolvedKey) aliasKeys.add(normVt);
        }
      }

      // Deduplicate accounts_list: keep only the canonical key for this user
      const list = (await this.ctx.storage.get("accounts_list")) || [];
      const cleanedList = list.filter(k => k === resolvedKey || !aliasKeys.has(k));
      if (!cleanedList.includes(resolvedKey)) {
        cleanedList.push(resolvedKey);
      }
      if (cleanedList.length !== list.length || !list.includes(resolvedKey)) {
        await this.ctx.storage.put("accounts_list", cleanedList);
      }

      return Response.json({ ok: true, accountKey: resolvedKey, updatedAt: body.updatedAt });
    }

    return new Response("Not Found", { status: 404 });
  }
}

async function getAllAccountKeys(env) {
  const id = env.FILAMENT_STORE.idFromName("global");
  const stub = env.FILAMENT_STORE.get(id);
  const res = await stub.fetch("https://internal/accounts", { method: "GET" });
  const data = await res.json();
  return data.accounts || [];
}

async function getDbStateForAccount(env, accountKey) {
  const key = normalizeAccountKey(accountKey);
  if (!key) return null;
  const id = env.FILAMENT_STORE.idFromName("global");
  const stub = env.FILAMENT_STORE.get(id);
  const res = await stub.fetch(`https://internal/state?account=${encodeURIComponent(key)}`, { method: "GET" });
  const data = await res.json();
  return data && !data.empty ? data : null;
}

async function saveDbStateForAccount(env, accountKey, state) {
  const key = resolveCanonicalAccountKey(accountKey, state);
  if (!key) return null;
  state.updatedAt = Date.now();
  const id = env.FILAMENT_STORE.idFromName("global");
  const stub = env.FILAMENT_STORE.get(id);
  const res = await stub.fetch(`https://internal/state?account=${encodeURIComponent(key)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(state)
  });
  return await res.json().catch(() => null);
}

function getMatrixBaseUrl(region) {
  return region === "cn" ? "https://matrix.elegoo.com.cn" : "https://matrix.elegoo.com";
}

function getMatrixHeaders(token) {
  const h = {
    "Accept": "application/json, text/plain, */*",
    "Content-Type": "application/json; charset=utf-8",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) ElegooSlicer/1.2.0"
  };
  if (token) {
    const clean = String(token).replace(/^Bearer\s+/i, "").trim();
    h["Authorization"] = `Bearer ${clean}`;
    h["token"] = clean;
    h["X-Token"] = clean;
  }
  return h;
}

async function matrixFetch(region, token, endpoint, method = "GET", payload = null) {
  const baseUrl = getMatrixBaseUrl(region);
  const url = baseUrl + endpoint;
  const opts = {
    method,
    headers: getMatrixHeaders(token)
  };
  if (payload && method !== "GET") {
    opts.body = typeof payload === "string" ? payload : JSON.stringify(payload);
  }
  const resp = await fetch(url, opts);
  return await resp.json();
}

function round1(num) {
  return Math.round((Number(num) + Number.EPSILON) * 10) / 10;
}

function round2(num) {
  return Math.round((Number(num) + Number.EPSILON) * 100) / 100;
}

const COLOR_NAMES_IT = {
  "#FFFFFF": "Bianco",
  "#F5F7FA": "Bianco",
  "#898989": "Grigio",
  "#808080": "Grigio",
  "#7C8594": "Grigio",
  "#F72221": "Rosso",
  "#FF3B30": "Rosso",
  "#FF0000": "Rosso",
  "#000000": "Nero",
  "#1E1E24": "Nero",
  "#22252E": "Nero",
  "#00D2FF": "Ciano",
  "#36A8E1": "Azzurro",
  "#007AFF": "Blu",
  "#34C759": "Verde",
  "#00FF00": "Verde",
  "#FFCC00": "Giallo",
  "#FFFF00": "Giallo",
  "#FF9500": "Arancione",
  "#AF52DE": "Viola"
};

const DEFAULT_IGNORED_OLD_TASK_IDS = [];

const FIXED_MANUAL_LOAD_PURGE_GRAMS = 0.3;
const FIXED_EXTRA_START_PURGE_GRAMS = 0.3;

function computeSlicerStartPurgeRefundGrams(lValue) {
  const l = Math.max(0, Math.min(2000, Math.round(Number(lValue) || 0)));
  if (l <= 67) return 0;
  return round2((l - 67) * 0.003);
}

const DEFAULT_PURGE_SETTINGS = {
  startPurgeL: 200,
  startPurgeGrams: FIXED_EXTRA_START_PURGE_GRAMS,
  skippedStartPurgeRefundGrams: computeSlicerStartPurgeRefundGrams(200),
  startPurgeOnlyOnSlotChange: true,
  autoManualLoadEnabled: true,
  manualLoadPurgeGrams: FIXED_MANUAL_LOAD_PURGE_GRAMS,
  defaultManualPurgeGrams: 1.0,
  updatedAt: 0
};

function normalizePurgeSettings(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  let startPurgeL = DEFAULT_PURGE_SETTINGS.startPurgeL;
  if (src.startPurgeL !== undefined && src.startPurgeL !== null) {
    const str = String(src.startPurgeL).trim().replace(",", ".");
    if (str !== "") {
      const n = Number(str);
      if (Number.isFinite(n)) {
        startPurgeL = Math.max(0, Math.min(2000, Math.round(n)));
      }
    }
  }
  return {
    startPurgeL,
    startPurgeGrams: FIXED_EXTRA_START_PURGE_GRAMS,
    skippedStartPurgeRefundGrams: computeSlicerStartPurgeRefundGrams(startPurgeL),
    startPurgeOnlyOnSlotChange: true,
    autoManualLoadEnabled: true,
    manualLoadPurgeGrams: FIXED_MANUAL_LOAD_PURGE_GRAMS,
    defaultManualPurgeGrams: 1.0,
    updatedAt: Math.max(0, Number(src.updatedAt || 0) || 0)
  };
}

function mergePurgeSettings(primary, secondary) {
  const hasPrimary = Boolean(primary && typeof primary === "object");
  const hasSecondary = Boolean(secondary && typeof secondary === "object");
  if (!hasPrimary && !hasSecondary) return normalizePurgeSettings(DEFAULT_PURGE_SETTINGS);
  if (!hasSecondary) return normalizePurgeSettings(primary);
  if (!hasPrimary) return normalizePurgeSettings(secondary);
  const p = normalizePurgeSettings(primary);
  const s = normalizePurgeSettings(secondary);
  return s.updatedAt > p.updatedAt ? s : p;
}

function normalizeLayerProfile(raw) {
  if (!raw || typeof raw !== "object") return null;
  const filename = String(raw.filename || "").trim();
  const baseName = filename ? filename.split("/").pop().split("\\").pop() : "";
  const fileKey = String(raw.fileKey || normalizeFileKey(baseName)).trim().toLowerCase();
  if (!fileKey || !Array.isArray(raw.points) || raw.points.length === 0) return null;
  const points = raw.points
    .filter(pt => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1])))
    .map(pt => {
      const l = Math.max(0, Math.round(Number(pt[0])));
      const g = Math.max(0, round2(Number(pt[1])));
      if (pt.length >= 4 && Number.isFinite(Number(pt[2])) && Number.isFinite(Number(pt[3]))) {
        const sec = Math.max(0, Math.round(Number(pt[2]) * 10) / 10);
        const pct = Math.max(0, Math.min(100, round2(Number(pt[3]))));
        return [l, g, sec, pct];
      }
      if (pt.length >= 3 && Number.isFinite(Number(pt[2]))) {
        const sec = Math.max(0, Math.round(Number(pt[2]) * 10) / 10);
        return [l, g, sec];
      }
      return [l, g];
    })
    .sort((a, b) => a[0] - b[0]);
  if (points.length === 0) return null;
  const totalLayers = Math.max(1, Math.round(Number(raw.totalLayers || (points[points.length - 1][0] + 1))));
  const totalGrams = Math.max(0, round2(Number(raw.totalGrams || points[points.length - 1][1])));
  if (totalGrams <= 0) return null;
  let byT;
  if (raw.byT && typeof raw.byT === "object") {
    const clean = {};
    for (const [k, arr] of Object.entries(raw.byT)) {
      if (!Array.isArray(arr) || arr.length === 0) continue;
      const pts = arr
        .filter(pt => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(Number(pt[0])) && Number.isFinite(Number(pt[1])))
        .map(pt => [Math.max(0, Math.round(Number(pt[0]))), Math.max(0, round2(Number(pt[1])))])
        .sort((a, b) => a[0] - b[0]);
      if (pts.length > 0) clean[String(k)] = pts;
    }
    if (Object.keys(clean).length >= 2) byT = clean;
  }
  return {
    filename: baseName || fileKey,
    fileKey,
    totalLayers,
    totalGrams,
    points,
    ...(byT ? { byT } : {}),
    createdAt: Math.max(0, Number(raw.createdAt || Date.now()))
  };
}

function mergeLayerProfiles(primaryList, secondaryList) {
  const byKey = new Map();
  const addAll = (list) => {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const p = normalizeLayerProfile(raw);
      if (!p) continue;
      const prev = byKey.get(p.fileKey);
      if (!prev || p.createdAt >= prev.createdAt) {
        byKey.set(p.fileKey, p);
      }
    }
  };
  addAll(secondaryList);
  addAll(primaryList);
  return Array.from(byKey.values())
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 40);
}

function interpolateLayerColumn(points, targetLayer, colIdx) {
  if (!Array.isArray(points) || points.length === 0) return null;
  const layer = Math.max(0, Number(targetLayer || 0));
  const valAt = (pt) => (Array.isArray(pt) && pt.length > colIdx && Number.isFinite(Number(pt[colIdx]))) ? Number(pt[colIdx]) : null;
  if (layer <= points[0][0]) return valAt(points[0]);
  const last = points[points.length - 1];
  if (layer >= last[0]) return valAt(last);
  for (let i = 1; i < points.length; i++) {
    const p0 = points[i - 1];
    const p1 = points[i];
    if (layer <= p1[0]) {
      const v0 = valAt(p0);
      const v1 = valAt(p1);
      if (v0 === null || v1 === null) return null;
      const span = p1[0] - p0[0];
      if (span <= 0) return v1;
      const frac = (layer - p0[0]) / span;
      return v0 + (v1 - v0) * frac;
    }
  }
  return valAt(last);
}

function interpolateLayerPoints(points, targetLayer) {
  const v = interpolateLayerColumn(points, targetLayer, 1);
  return v === null ? 0 : round2(v);
}

function resolveSpoolIdForToolIndex(state, toolIdx, fileMeta) {
  const spools = Array.isArray(state?.spools) ? state.spools : [];
  if (fileMeta && fileMeta.colorMap) {
    try {
      const cmap = typeof fileMeta.colorMap === "string" ? JSON.parse(fileMeta.colorMap) : fileMeta.colorMap;
      if (Array.isArray(cmap)) {
        const hit = cmap.find(c => Number(c?.t) === Number(toolIdx));
        if (hit && hit.t !== undefined) {
          const bySlot = spools.find(s => Number(s.slot) === Number(hit.t) + 1);
          if (bySlot) return bySlot.id;
        }
      }
    } catch {}
  }
  const slotNum = Number(toolIdx) + 1;
  const bySlot = spools.find(s => Number(s.slot) === slotNum);
  return bySlot ? bySlot.id : (spools[0]?.id || "");
}

function lookupExactLayerGrams(state, filename, stoppedLayer, totalLayers, totalEstimatedGrams, fileMeta, timingHint = null) {
  const stopL = Math.round(Number(stoppedLayer || 0));
  if (stopL <= 0) return null;
  const list = Array.isArray(state?.layerProfiles) ? state.layerProfiles : [];
  if (list.length === 0) return null;
  const targetKey = normalizeFileKey(filename);
  let profile = list.find(p => p && p.fileKey === targetKey) || null;
  let matchedBy = "exact";
  if (!profile && totalLayers > 0 && totalEstimatedGrams > 0) {
    const tolG = Math.max(0.5, totalEstimatedGrams * 0.02);
    profile = list.find(p =>
      p &&
      Math.abs(Number(p.totalLayers || 0) - Number(totalLayers)) <= 2 &&
      Math.abs(Number(p.totalGrams || 0) - Number(totalEstimatedGrams)) <= tolG
    ) || null;
    matchedBy = "fuzzy";
  }
  if (!profile || !Array.isArray(profile.points) || profile.points.length === 0) return null;

  const lastPtLayer = Number(profile.points[profile.points.length - 1][0] || 0);
  const profileTotalLayers = Number(profile.totalLayers || totalLayers || 1);
  const isOneBased = lastPtLayer >= profileTotalLayers;
  const maxIdx = isOneBased ? lastPtLayer : Math.max(0, profileTotalLayers - 1);
  const curIdx = isOneBased
    ? Math.max(0, Math.min(maxIdx, stopL))
    : Math.max(0, Math.min(maxIdx, stopL - 1));
  const prevIdx = isOneBased
    ? Math.max(0, Math.min(maxIdx, stopL - 1))
    : (stopL >= 2 ? Math.max(0, Math.min(maxIdx, stopL - 2)) : -1);

  let evalLayer = curIdx;
  let layerFrac = null;
  let fracMethod = "";
  let scaleFirstLayer = false;

  if (timingHint && typeof timingHint === "object") {
    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    const snapDur = Number(timingHint.printDuration || 0);
    const extraSec = (
      Number(timingHint.endTimeMs || 0) > 0 &&
      Number(timingHint.lastPrintingAt || 0) > 0 &&
      Number(timingHint.endTimeMs) > Number(timingHint.lastPrintingAt) &&
      !timingHint.wasPaused
    )
      ? Math.min(90, (Number(timingHint.endTimeMs) - Number(timingHint.lastPrintingAt)) / 1000)
      : 0;
    const stopDurSec = snapDur > 0 ? (snapDur + extraSec) : 0;

    const t0 = prevIdx >= 0 ? interpolateLayerColumn(profile.points, prevIdx, 2) : 0;
    const t1 = interpolateLayerColumn(profile.points, curIdx, 2);
    const layerDurSec = (t0 !== null && t1 !== null && t1 > t0) ? (t1 - t0) : 0;

    const b0 = prevIdx >= 0 ? interpolateLayerColumn(profile.points, prevIdx, 3) : 0;
    const b1 = interpolateLayerColumn(profile.points, curIdx, 3);
    const bSpan = (b0 !== null && b1 !== null && b1 > b0) ? (b1 - b0) : 0;

    let byteFrac = null;
    const progVal = Number(timingHint.progress || 0);
    if (bSpan >= 1.0 && progVal > 0 && progVal < 100) {
      const pMid = progVal + 0.5;
      if (pMid >= b0 - 0.5 && pMid <= b1 + 0.5) {
        byteFrac = clamp01((pMid - b0) / bSpan);
      }
    }

    const enteredLayer = Number(timingHint.layerEnteredAtLayer || 0);
    const enteredDur = Number(timingHint.layerEnteredAtDurSec || 0);
    const prevLastDur = Number(timingHint.prevLayerLastDurSec || 0);

    let frac = 0.5;
    if (
      layerDurSec >= 3 &&
      enteredLayer === stopL &&
      enteredDur > 0 &&
      prevLastDur > 0 &&
      enteredDur >= prevLastDur &&
      stopDurSec >= prevLastDur
    ) {
      const lowerEntry = Math.max(prevLastDur, enteredDur - layerDurSec);
      const upperEntry = enteredDur;
      const entryDur = (lowerEntry + upperEntry) / 2;
      frac = clamp01((stopDurSec - entryDur) / layerDurSec);
      fracMethod = "layer_time";
    } else if (
      layerDurSec >= 3 &&
      enteredLayer === stopL &&
      enteredDur > 0 &&
      stopDurSec > enteredDur
    ) {
      const minElapsed = stopDurSec - enteredDur;
      const minFrac = clamp01(minElapsed / layerDurSec);
      if (byteFrac !== null && byteFrac >= minFrac - 0.1) {
        frac = Math.max(minFrac, byteFrac);
        fracMethod = "byte_progress";
      } else if (t0 !== null && t1 !== null && stopDurSec >= t0 && stopDurSec <= t1) {
        frac = Math.max(minFrac, clamp01((stopDurSec - t0) / layerDurSec));
        fracMethod = "global_time";
      } else {
        frac = clamp01((minElapsed + Math.min(30, layerDurSec * 0.25)) / layerDurSec);
        fracMethod = "layer_elapsed";
      }
    } else if (byteFrac !== null) {
      frac = byteFrac;
      fracMethod = "byte_progress";
    } else if (layerDurSec >= 3 && stopDurSec > 0 && t0 !== null && t1 !== null && stopDurSec >= t0 && stopDurSec <= t1) {
      frac = clamp01((stopDurSec - t0) / layerDurSec);
      fracMethod = "global_time";
    } else {
      frac = 0.5;
      fracMethod = "midpoint";
    }

    layerFrac = round2(frac);
    if (prevIdx >= 0) {
      evalLayer = prevIdx + frac;
    } else {
      evalLayer = 0;
      scaleFirstLayer = true;
    }
  }

  const exactGrams = scaleFirstLayer
    ? round2(interpolateLayerPoints(profile.points, 0) * layerFrac)
    : interpolateLayerPoints(profile.points, evalLayer);
  if (!(exactGrams > 0)) return null;
  let spoolUsages;
  if (profile.byT && typeof profile.byT === "object") {
    const bySpool = new Map();
    let sumT = 0;
    for (const [tKey, pts] of Object.entries(profile.byT)) {
      const gRaw = interpolateLayerPoints(pts, evalLayer);
      const g = scaleFirstLayer ? round2(gRaw * layerFrac) : gRaw;
      if (g > 0.01) {
        sumT += g;
        const sid = resolveSpoolIdForToolIndex(state, Number(tKey), fileMeta);
        if (sid) bySpool.set(sid, round2((bySpool.get(sid) || 0) + g));
      }
    }
    if (bySpool.size >= 2 && sumT > 0) {
      const usages = Array.from(bySpool.entries())
        .map(([spoolId, grams]) => ({ spoolId, grams: round2((grams * exactGrams) / sumT) }))
        .sort((a, b) => b.grams - a.grams);
      const diff = round2(exactGrams - usages.reduce((a, u) => a + u.grams, 0));
      if (diff !== 0 && usages[0]) usages[0].grams = Math.max(0, round2(usages[0].grams + diff));
      spoolUsages = usages.filter(u => u.grams > 0);
    }
  }
  return {
    exactGrams,
    ...(spoolUsages && spoolUsages.length >= 2 ? { spoolUsages } : {}),
    ...(layerFrac !== null ? { layerFrac, fracMethod } : {}),
    totalLayers: Number(profile.totalLayers || totalLayers || 0),
    matchedBy
  };
}

function resolveInitialSpoolForPrint(state, usageRes, snap, fileMeta) {
  const spools = Array.isArray(state?.spools) ? state.spools : [];
  if (snap?.initialSlot >= 1 && snap.initialSlot <= 4) {
    const byInit = spools.find(s => Number(s.slot) === Number(snap.initialSlot));
    if (byInit) return byInit;
  }
  if (fileMeta && fileMeta.colorMap) {
    try {
      const cmap = typeof fileMeta.colorMap === "string" ? JSON.parse(fileMeta.colorMap) : fileMeta.colorMap;
      if (Array.isArray(cmap) && cmap.length > 0) {
        const tRaw = cmap[0]?.t;
        if (tRaw !== undefined && Number(tRaw) >= 0 && Number(tRaw) <= 3) {
          const byT = spools.find(s => Number(s.slot) === Number(tRaw) + 1);
          if (byT) return byT;
        }
      }
    } catch {}
  }
  if (usageRes?.spoolId) {
    const byPrimary = spools.find(s => s.id === usageRes.spoolId);
    if (byPrimary) return byPrimary;
  }
  if (Array.isArray(usageRes?.spoolUsages) && usageRes.spoolUsages.length > 0) {
    const first = spools.find(s => s.id === usageRes.spoolUsages[0].spoolId);
    if (first) return first;
  }
  return null;
}

function resolveLastSlotFromUsage(state, usageRes, snap) {
  const spools = Array.isArray(state?.spools) ? state.spools : [];
  if (snap?.activeSlot >= 1 && snap.activeSlot <= 4) return Number(snap.activeSlot);
  const primaryId = usageRes?.spoolId || (Array.isArray(usageRes?.spoolUsages) && usageRes.spoolUsages[0]?.spoolId) || "";
  if (primaryId) {
    const sp = spools.find(s => s.id === primaryId);
    if (sp && sp.slot >= 1 && sp.slot <= 4) return Number(sp.slot);
  }
  return undefined;
}

function extractPrinterBootTimestamp(updateTimes) {
  if (!updateTimes || typeof updateTimes !== "object") return 0;
  const candidates = [
    Number(updateTimes.canvas_info?.active_canvas_id || 0),
    Number(updateTimes.canvas_info?.auto_refill || 0),
    Number(updateTimes.extruder?.filament_detect_enable || 0),
    Number(updateTimes.machine_status?.sub_status_reason_code || 0)
  ].filter(t => t > 1e12);
  if (candidates.length === 0) return 0;
  return Math.min(...candidates);
}

function resolveStartPurgeForNewPrint(state, usageRes, snap, fileMeta, printTimestamp) {
  const ps = normalizePurgeSettings(state?.purgeSettings);
  if (!(ps.startPurgeGrams > 0) && !(ps.skippedStartPurgeRefundGrams > 0)) return { grams: 0, spoolId: "" };
  const pTs = Number(printTimestamp || 0);
  if (ps.updatedAt > 0 && pTs > 0 && pTs < ps.updatedAt - 60000) {
    return { grams: 0, spoolId: "" };
  }
  const initialSpool = resolveInitialSpoolForPrint(state, usageRes, snap, fileMeta);
  if (!initialSpool) return { grams: 0, spoolId: "" };

  if (ps.startPurgeOnlyOnSlotChange) {
    const hasPrePrintTray = snap && typeof snap.prePrintTraySlot === "number" && (snap.prePrintTraySlot === -1 || (snap.prePrintTraySlot >= 1 && snap.prePrintTraySlot <= 4));
    const hasReloadFlag = snap && typeof snap.initialTrayReloaded === "boolean";
    if (hasReloadFlag || hasPrePrintTray) {
      const initialSlotNum = Number(initialSpool.slot || 0);
      if (snap.initialTrayReloaded === true) {
        return ps.startPurgeGrams > 0 ? { grams: ps.startPurgeGrams, spoolId: initialSpool.id } : { grams: 0, spoolId: "" };
      }
      if (hasPrePrintTray && snap.prePrintTraySlot === -1) {
        return ps.startPurgeGrams > 0 ? { grams: ps.startPurgeGrams, spoolId: initialSpool.id } : { grams: 0, spoolId: "" };
      }
      if (hasPrePrintTray && initialSlotNum >= 1 && initialSlotNum <= 4 && snap.prePrintTraySlot !== initialSlotNum) {
        return ps.startPurgeGrams > 0 ? { grams: ps.startPurgeGrams, spoolId: initialSpool.id } : { grams: 0, spoolId: "" };
      }
      const bootAt = Number(state?.lastPrinterBootAt || 0);
      const snapStart = Number(snap?.startedAtMs || 0);
      const rebootedAtStart = bootAt > 0 && snapStart > 0 && Math.abs(bootAt - snapStart) <= 120000;
      if (!rebootedAtStart && (snap.initialTrayReloaded === false || (hasPrePrintTray && initialSlotNum >= 1 && snap.prePrintTraySlot === initialSlotNum))) {
        return ps.skippedStartPurgeRefundGrams > 0
          ? { grams: round2(-ps.skippedStartPurgeRefundGrams), spoolId: initialSpool.id }
          : { grams: 0, spoolId: "" };
      }
      return ps.startPurgeGrams > 0 ? { grams: ps.startPurgeGrams, spoolId: initialSpool.id } : { grams: 0, spoolId: "" };
    }

    const cutoffTs = pTs > 0 ? pTs : Date.now();
    let prevEntry = null;
    for (const p of state?.prints || []) {
      if (!p || (p.entryType === "purge" && p.purgeSource !== "auto_load")) continue;
      const ts = Number(p.timestamp || 0);
      if (ts > 0 && ts < cutoffTs) {
        if (!prevEntry || ts > Number(prevEntry.timestamp || 0)) {
          prevEntry = p;
        }
      }
    }
    if (prevEntry) {
      let prevSlot = Number(prevEntry.lastSlot || 0);
      if (!(prevSlot >= 1 && prevSlot <= 4)) {
        const spools = Array.isArray(state?.spools) ? state.spools : [];
        let prevSpoolId = prevEntry.spoolId || "";
        if (Array.isArray(prevEntry.spoolUsages) && prevEntry.spoolUsages.length > 0) {
          prevSpoolId = prevEntry.spoolUsages[prevEntry.spoolUsages.length - 1]?.spoolId || prevSpoolId;
        }
        const prevSpool = spools.find(s => s.id === prevSpoolId);
        if (prevSpool && prevSpool.slot >= 1 && prevSpool.slot <= 4) {
          prevSlot = Number(prevSpool.slot);
        }
      }
      const bootAt = Number(state?.lastPrinterBootAt || 0);
      const rebootedSincePrev = bootAt > 0 && bootAt > Number(prevEntry.timestamp || 0) + 15000 && (pTs <= 0 || bootAt <= pTs + 60000);
      const prevLeftFilamentLoaded =
        (prevEntry.entryType === "purge" && prevEntry.purgeSource === "auto_load") ||
        (prevEntry.entryType !== "purge" && Number(prevEntry.status) !== 1);
      if (prevLeftFilamentLoaded && !rebootedSincePrev && prevSlot >= 1 && prevSlot <= 4 && Number(initialSpool.slot) === prevSlot) {
        return ps.skippedStartPurgeRefundGrams > 0
          ? { grams: round2(-ps.skippedStartPurgeRefundGrams), spoolId: initialSpool.id }
          : { grams: 0, spoolId: "" };
      }
    }
  }

  return ps.startPurgeGrams > 0 ? { grams: ps.startPurgeGrams, spoolId: initialSpool.id } : { grams: 0, spoolId: "" };
}

function applyStartPurgeToUsageResult(usageRes, baseActualGrams, purgeInfo) {
  const baseGrams = round2(Number(baseActualGrams || 0));
  const baseUsages = Array.isArray(usageRes?.spoolUsages) && usageRes.spoolUsages.length > 0
    ? usageRes.spoolUsages.map(u => ({ spoolId: String(u.spoolId), grams: round2(Number(u.grams || 0)) })).filter(u => u.spoolId && u.grams > 0)
    : (usageRes?.spoolId && baseGrams > 0 ? [{ spoolId: String(usageRes.spoolId), grams: baseGrams }] : []);

  const purgeGrams = round2(Number(purgeInfo?.grams || 0));
  const purgeSpoolId = String(purgeInfo?.spoolId || "");
  if (purgeGrams === 0 || !purgeSpoolId) {
    return {
      spoolId: usageRes?.spoolId || baseUsages[0]?.spoolId || "",
      spoolUsages: baseUsages.length > 1 ? baseUsages : undefined,
      finalActualGrams: baseGrams,
      startPurgeGrams: 0,
      startPurgeSpoolId: ""
    };
  }

  let appliedDelta = 0;
  if (purgeGrams > 0) {
    const existing = baseUsages.find(u => u.spoolId === purgeSpoolId);
    if (existing) {
      existing.grams = round2(existing.grams + purgeGrams);
    } else {
      baseUsages.push({ spoolId: purgeSpoolId, grams: purgeGrams });
    }
    appliedDelta = purgeGrams;
  } else {
    const target = baseUsages.find(u => u.spoolId === purgeSpoolId) || baseUsages[0];
    if (target) {
      const actualRefund = Math.min(Math.abs(purgeGrams), Math.max(0, round2(target.grams - 0.1)));
      if (actualRefund > 0) {
        target.grams = round2(target.grams - actualRefund);
        appliedDelta = round2(-actualRefund);
      }
    }
  }
  baseUsages.sort((a, b) => b.grams - a.grams);
  const finalActualGrams = round2(baseUsages.reduce((a, u) => a + u.grams, 0));
  return {
    spoolId: baseUsages[0]?.spoolId || usageRes?.spoolId || "",
    spoolUsages: baseUsages.length > 1 ? baseUsages : undefined,
    finalActualGrams,
    startPurgeGrams: appliedDelta,
    startPurgeSpoolId: appliedDelta !== 0 ? purgeSpoolId : ""
  };
}

function detectIdleManualLoadPurge(state, opts = {}) {
  const { activeTrayZeroIdx = -2, trayUpdateTime = 0, isActivelyPrinting = false, rawState = "", now = Date.now(), newlyDeductedBySpool = null } = opts;
  if (!(activeTrayZeroIdx >= -1 && activeTrayZeroIdx <= 3)) return false;

  const ps = normalizePurgeSettings(state?.purgeSettings);
  const prevObs = state?.lastObservedTrayState && typeof state.lastObservedTrayState === "object"
    ? state.lastObservedTrayState
    : null;
  const hasRecentActiveSnap = Object.values(state?.liveSnapshotsByFile || {}).some(
    s => s && !s.finalized && Number(s.lastPrintingAt || 0) > 0 && (now - Number(s.lastPrintingAt)) < 120000
  );
  const isGenuinelyIdle = !isActivelyPrinting && !ACTIVE_PRINT_STATES.has(rawState) && !hasRecentActiveSnap;
  let changed = false;

  if (
    ps.autoManualLoadEnabled &&
    ps.manualLoadPurgeGrams > 0 &&
    isGenuinelyIdle &&
    prevObs !== null &&
    typeof prevObs.trayId === "number" &&
    activeTrayZeroIdx >= 0 &&
    activeTrayZeroIdx <= 3 &&
    activeTrayZeroIdx !== prevObs.trayId &&
    !(trayUpdateTime > 0 && ps.updatedAt > 0 && trayUpdateTime < ps.updatedAt - 60000)
  ) {
    const slotNum = activeTrayZeroIdx + 1;
    const eventTs = trayUpdateTime > 0 ? trayUpdateTime : now;
    const bucket = Math.floor(eventTs / 120000);
    const cloudTaskId = `auto-load:slot${slotNum}:${bucket}`;
    const manualDeleted = new Set((state.manuallyDeletedTaskIds || []).map(String));
    const ignoredSet = new Set((state.ignoredCloudTaskIds || []).map(String));
    const targetSpool = (state.spools || []).find(s => Number(s.slot) === slotNum);

    if (targetSpool && !manualDeleted.has(cloudTaskId) && !ignoredSet.has(cloudTaskId)) {
      const alreadyExists = (state.prints || []).some(p => {
        if (!p) return false;
        if (p.cloudTaskId === cloudTaskId) return true;
        if (p.entryType === "purge" && p.purgeSource === "auto_load" && p.spoolId === targetSpool.id) {
          return Math.abs(Number(p.timestamp || 0) - eventTs) <= 180000;
        }
        return false;
      });
      if (!alreadyExists) {
        adjustSpoolsForPrintUsages(
          state.spools,
          [{ spoolId: targetSpool.id, grams: ps.manualLoadPurgeGrams }],
          -1,
          { newlyDeductedBySpool }
        );
        state.prints = state.prints || [];
        state.prints.unshift({
          id: "purge-" + now + "-" + Math.random().toString(36).slice(2, 6),
          cloudTaskId,
          filename: `Spurgo cambio filamento (Slot A${slotNum})`,
          entryType: "purge",
          purgeSource: "auto_load",
          status: 1,
          spoolId: targetSpool.id,
          lastSlot: slotNum,
          totalEstimatedGrams: ps.manualLoadPurgeGrams,
          progressPct: 100,
          actualGrams: ps.manualLoadPurgeGrams,
          gramsDeducted: true,
          timestamp: eventTs
        });
        changed = true;
      }
    }
  }

  if (!prevObs || prevObs.trayId !== activeTrayZeroIdx || (trayUpdateTime > 0 && trayUpdateTime > Number(prevObs.updateTime || 0))) {
    state.lastObservedTrayState = {
      trayId: activeTrayZeroIdx,
      updateTime: trayUpdateTime || prevObs?.updateTime || 0,
      observedAt: now
    };
    changed = true;
  }

  return changed;
}

function normalizeColorHex(raw) {
  if (!raw) return "";
  let str = String(raw).trim().replace(/^#/, "").replace(/^0x/i, "");
  if (str.length === 8) str = str.slice(0, 6);
  if (/^[0-9A-Fa-f]{6}$/.test(str)) return "#" + str.toUpperCase();
  return "";
}

function parseHexToRgb(hex) {
  const norm = normalizeColorHex(hex);
  if (!norm) return null;
  return {
    r: parseInt(norm.slice(1, 3), 16),
    g: parseInt(norm.slice(3, 5), 16),
    b: parseInt(norm.slice(5, 7), 16)
  };
}

function guessColorNameItalian(hex) {
  const norm = normalizeColorHex(hex);
  if (norm && COLOR_NAMES_IT[norm]) return COLOR_NAMES_IT[norm];
  const rgb = parseHexToRgb(norm);
  if (!rgb) return "Colore";
  const { r, g, b } = rgb;
  if (r > 225 && g > 225 && b > 225) return "Bianco";
  if (r < 38 && g < 38 && b < 38) return "Nero";
  if (Math.abs(r - g) < 20 && Math.abs(g - b) < 20) return "Grigio";
  if (r > 180 && g < 85 && b < 85) return "Rosso";
  if (r > 200 && g > 170 && b < 70) return "Giallo";
  if (r > 200 && g > 95 && b < 60) return "Arancione";
  if (g > 150 && r < 100 && b < 110) return "Verde";
  if (b > 160 && r < 95) return "Blu";
  return norm || "Colore";
}

function areColorsEquivalentOnCanvas(hexA, hexB) {
  const a = normalizeColorHex(hexA);
  const b = normalizeColorHex(hexB);
  if (!a || !b) return false;
  if (a === b) return true;
  if (COLOR_NAMES_IT[a] && COLOR_NAMES_IT[b] && COLOR_NAMES_IT[a] === COLOR_NAMES_IT[b]) return true;
  const guessA = guessColorNameItalian(a);
  const guessB = guessColorNameItalian(b);
  if (!guessA.startsWith("#") && guessA === guessB) return true;
  const rgbA = parseHexToRgb(a);
  const rgbB = parseHexToRgb(b);
  if (!rgbA || !rgbB) return false;
  const dist = Math.sqrt(
    Math.pow(rgbA.r - rgbB.r, 2) +
    Math.pow(rgbA.g - rgbB.g, 2) +
    Math.pow(rgbA.b - rgbB.b, 2)
  );
  return dist < 60;
}

function normalizeFileKey(name) {
  return String(name || "").trim().replace(/^\/+/, "").toLowerCase();
}

function isSyntheticTaskId(id) {
  const s = String(id || "");
  return s.startsWith("snap:") || s.startsWith("file:");
}

function printsMatchSameSession(a, b) {
  if (!a || !b) return false;
  if (a.id && b.id && a.id === b.id) return true;
  if (a.cloudTaskId && (b.cloudTaskId === a.cloudTaskId || b.snapshotTaskId === a.cloudTaskId)) return true;
  if (a.snapshotTaskId && (b.cloudTaskId === a.snapshotTaskId || b.snapshotTaskId === a.snapshotTaskId)) return true;
  if (a.taskUuid && b.taskUuid && a.taskUuid === b.taskUuid) return true;
  return false;
}

function unpackCloudReportData(rawData) {
  if (!rawData) return {};
  if (Array.isArray(rawData)) {
    const map = {};
    const times = {};
    for (const item of rawData) {
      if (item && item.reportLinkKey) {
        try {
          map[item.reportLinkKey] = typeof item.reportValue === "string" ? JSON.parse(item.reportValue) : item.reportValue;
        } catch {
          map[item.reportLinkKey] = item.reportValue;
        }
        times[item.reportLinkKey] = Number(item?.updateTime || 0);
      }
    }
    Object.defineProperty(map, "_updateTimes", { value: times, enumerable: false, configurable: true });
    return map;
  }
  if (typeof rawData !== "object") return {};
  const result = {};
  const updateTimes = {};
  for (const [key, val] of Object.entries(rawData)) {
    if (Array.isArray(val)) {
      const subObj = {};
      const subTimes = {};
      for (const item of val) {
        const linkKey = item?.reportLinkKey;
        const rawVal = item?.reportValue;
        if (!linkKey) continue;
        subTimes[linkKey] = Number(item?.updateTime || 0);
        if (typeof rawVal === "string") {
          const trimmed = rawVal.trim();
          if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
            try {
              subObj[linkKey] = JSON.parse(trimmed);
              continue;
            } catch {}
          }
        }
        subObj[linkKey] = rawVal;
      }
      result[key] = subObj;
      updateTimes[key] = subTimes;
    } else if (typeof val === "string") {
      try { result[key] = JSON.parse(val); } catch { result[key] = val; }
    } else {
      result[key] = val;
    }
  }
  Object.defineProperty(result, "_updateTimes", { value: updateTimes, enumerable: false, configurable: true });
  return result;
}

function ensureFourCanvasSlotsExist(state) {
  const defaultColors = ["#FFFFFF", "#898989", "#F72221", "#000000"];
  state.spools = state.spools || [];
  for (let slotNum = 1; slotNum <= 4; slotNum++) {
    const exists = state.spools.some(s => Number(s.slot) === slotNum);
    if (!exists) {
      const col = defaultColors[slotNum - 1];
      state.spools.push({
        id: `spool-slot-${slotNum}`,
        name: `PLA ${guessColorNameItalian(col)}`,
        material: "PLA",
        color: col,
        initialWeight: 1000,
        remainingWeight: 1000,
        slot: slotNum,
        createdAt: Date.now()
      });
    }
  }
}

function getLiveSnapshotForTask(state, filename, baseFilename, ev = null) {
  const snaps = state.liveSnapshotsByFile || {};
  const cand = (
    snaps[filename] ||
    snaps[baseFilename] ||
    snaps[normalizeFileKey(baseFilename)] ||
    (ev?.file_create_time ? snaps["ctime:" + ev.file_create_time] : null) ||
    null
  );
  if (!cand) return null;
  if (ev && (ev.begin_time || ev.end_time)) {
    const snapLastMs = Number(cand.lastPrintingAt || cand.updatedAt || cand.sessionId || 0);
    const beginMs = Number(ev.begin_time || 0) * 1000;
    const endMs = Number(ev.end_time || 0) * 1000;
    if (snapLastMs > 0) {
      if (beginMs > 0 && snapLastMs < beginMs - 60000) return null;
      if (endMs > 0 && snapLastMs > endMs + 3600 * 1000) return null;
      if (!beginMs && endMs > 0 && snapLastMs < endMs - 6 * 3600 * 1000) return null;
    }
  }
  return cand;
}

function finalizeMatchingSnapshotsForTask(state, filename, baseFilename, ev = null) {
  const snaps = state.liveSnapshotsByFile || {};
  const targetKey = normalizeFileKey(baseFilename);
  const taskUuid = String(ev?.task_id || "").trim();
  const ctimeKey = ev?.file_create_time ? "ctime:" + ev.file_create_time : "";
  const beginMs = Number(ev?.begin_time || 0) * 1000;
  const endMs = Number(ev?.end_time || 0) * 1000;
  let updated = false;
  for (const [k, s] of Object.entries(snaps)) {
    if (!s || s.finalized) continue;
    const rawKey = k.replace(/::prev:\d+$/, "");
    const snapKeyNorm = normalizeFileKey(String(s.filename || rawKey).split("/").pop().split("\\").pop());
    const matchesKey =
      (taskUuid && s.taskUuid && String(s.taskUuid) === taskUuid) ||
      (ctimeKey && k === ctimeKey) ||
      k === filename ||
      k === baseFilename ||
      rawKey === targetKey ||
      snapKeyNorm === targetKey;
    if (!matchesKey) continue;
    const snapLastMs = Number(s.lastPrintingAt || s.updatedAt || s.sessionId || 0);
    if (snapLastMs > 0 && (beginMs > 0 || endMs > 0) && !(taskUuid && s.taskUuid && String(s.taskUuid) === taskUuid)) {
      if (beginMs > 0 && snapLastMs < beginMs - 60000) continue;
      if (endMs > 0 && snapLastMs > endMs + 3600 * 1000) continue;
      if (!beginMs && endMs > 0 && snapLastMs < endMs - 6 * 3600 * 1000) continue;
    }
    s.finalized = true;
    updated = true;
  }
  return updated;
}

function findCachedFileMeta(state, filename, baseFilename, ev) {
  const cache = state.fileMetaCache || {};
  const direct =
    cache[filename] ||
    cache[normalizeFileKey(filename)] ||
    cache[normalizeFileKey(baseFilename)] ||
    (ev?.file_create_time ? cache["ctime:" + ev.file_create_time] : null);
  if (direct) return direct;

  const targetKey = normalizeFileKey(baseFilename);
  for (const [k, v] of Object.entries(cache)) {
    if (v && (normalizeFileKey(k) === targetKey || normalizeFileKey(v.filename) === targetKey)) {
      return v;
    }
  }
  return null;
}

function parseSlicerTimeSecFromFilename(filename) {
  const match = String(filename || "").match(/_(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?\.gcode$/i);
  if (!match) return 0;
  const d = Number(match[1] || 0);
  const h = Number(match[2] || 0);
  const m = Number(match[3] || 0);
  const s = Number(match[4] || 0);
  const total = d * 86400 + h * 3600 + m * 60 + s;
  return total > 0 ? total : 0;
}

function parseLayerHeightFromFilename(filename) {
  const match = String(filename || "").match(/_(0\.\d+)_(?:\d+h|\d+m|\d+s)/i);
  if (!match) return 0.2;
  const lh = parseFloat(match[1]);
  return lh > 0 && lh <= 1.0 ? lh : 0.2;
}

function estimateFilamentGramsFromDuration(durSec, filename) {
  const sec = Number(durSec || 0);
  if (sec <= 0) return 0;
  const layerHeight = parseLayerHeightFromFilename(filename);
  const layerScale = Math.max(0.3, Math.min(1.5, layerHeight / 0.2));
  return Math.max(0.5, round2(sec * 0.012667 * layerScale));
}

const TERMINAL_PRINT_STATES = new Set([
  "complete", "completed", "finish", "finished", "idle", "standby",
  "stop", "stopped", "cancel", "cancelled", "error", "failed"
]);
const STOPPED_PRINT_STATES = new Set([
  "stop", "stopped", "cancel", "cancelled", "error", "failed"
]);
const COMPLETED_PRINT_STATES = new Set([
  "complete", "completed", "finish", "finished"
]);
const ACTIVE_PRINT_STATES = new Set([
  "printing", "prepare", "heating", "homing", "leveling", "pause", "paused", "resuming"
]);

function recordSnapshotEntry(snaps, key, prevSnap, params) {
  const {
    isActivelyPrinting, isTerminalState, isReachedComplete, isReachedStopped,
    prog, currentLayer, totalLayer, printDuration, totalDuration = 0,
    remainingTimeSec = -1, wasPaused = false, activeSlot, filename,
    taskUuid = "", fileCreateTime = "", fnUpdateTime = 0,
    activeTrayZeroIdx = -2, trayUpdateTime = 0, prevObservedTray = null, now
  } = params;
  if (isActivelyPrinting) {
    const sameUuid = Boolean(taskUuid && prevSnap?.taskUuid && taskUuid === prevSnap.taskUuid);
    const startedNewSession = Boolean(
      prevSnap && (
        prevSnap.finalized ||
        (taskUuid && prevSnap.taskUuid && taskUuid !== prevSnap.taskUuid) ||
        (!sameUuid && (
          (Number(prevSnap.printDuration || 0) > 60 && printDuration < Number(prevSnap.printDuration || 0) - 30) ||
          (currentLayer > 0 && Number(prevSnap.currentLayer || 0) > 0 && currentLayer < Number(prevSnap.currentLayer) - 1) ||
          (Number(prevSnap.lastPrintingAt || 0) > 0 && (now - Number(prevSnap.lastPrintingAt)) > 15 * 60 * 1000 && printDuration < 180)
        ))
      )
    );
    if (startedNewSession && prevSnap && !prevSnap.finalized && (
      Number(prevSnap.progress || 0) >= 2 || Number(prevSnap.currentLayer || 0) >= 2 || prevSnap.reachedComplete
    )) {
      const archiveKey = `${key}::prev:${prevSnap.sessionId || prevSnap.lastPrintingAt || now}`;
      if (!snaps[archiveKey]) {
        snaps[archiveKey] = {
          ...prevSnap,
          firstIdleAt: Number(prevSnap.firstIdleAt || now)
        };
      }
    }
    const basePrev = startedNewSession ? {} : (prevSnap || {});
    const inferredStart = totalDuration > 0
      ? (now - totalDuration * 1000)
      : (printDuration > 0
        ? (now - printDuration * 1000)
        : ((fnUpdateTime > 0 && fnUpdateTime <= now && now - fnUpdateTime < 12 * 3600 * 1000) ? fnUpdateTime : now));
    const prevRem = Number(basePrev.lastRemainingSec || 0);
    const nextRem = (prog >= 2 && remainingTimeSec > 0) ? remainingTimeSec : prevRem;
    const slotDurations = { ...(basePrev.slotDurations && typeof basePrev.slotDurations === "object" ? basePrev.slotDurations : {}) };
    if (activeSlot >= 1 && activeSlot <= 4) {
      const prevDur = Number(basePrev.printDuration || 0);
      let deltaSec = 0;
      if (printDuration > prevDur) {
        deltaSec = printDuration - prevDur;
      } else if (Number(basePrev.lastPrintingAt || 0) > 0 && now > Number(basePrev.lastPrintingAt)) {
        deltaSec = Math.min(120, Math.max(5, Math.round((now - Number(basePrev.lastPrintingAt)) / 1000)));
      } else {
        deltaSec = printDuration > 0 ? printDuration : 30;
      }
      if (deltaSec > 0) {
        const sKey = String(activeSlot);
        slotDurations[sKey] = Number(slotDurations[sKey] || 0) + deltaSec;
      }
    }
    const sessionStartMs = Number(basePrev.startedAtMs || inferredStart);
    let prePrintTraySlot = basePrev.prePrintTraySlot;
    if (prePrintTraySlot === undefined) {
      if (activeTrayZeroIdx === -1) {
        prePrintTraySlot = -1;
      } else if (activeTrayZeroIdx >= 0 && activeTrayZeroIdx <= 3 && trayUpdateTime > 0 && trayUpdateTime < sessionStartMs - 10000) {
        prePrintTraySlot = activeTrayZeroIdx + 1;
      } else if (prevObservedTray && typeof prevObservedTray.trayId === "number") {
        if (prevObservedTray.trayId === -1) {
          prePrintTraySlot = -1;
        } else if (prevObservedTray.trayId >= 0 && prevObservedTray.trayId <= 3) {
          prePrintTraySlot = prevObservedTray.trayId + 1;
        }
      }
    } else if (activeTrayZeroIdx === -1 && !basePrev.initialSlot && currentLayer === 0 && prog === 0 && printDuration < 15) {
      prePrintTraySlot = -1;
    }
    const passedStartPrep = currentLayer >= 1 || prog >= 1 || printDuration >= 15;
    const reloadedAtStartNow = Boolean(
      activeTrayZeroIdx >= 0 &&
      activeTrayZeroIdx <= 3 &&
      trayUpdateTime > 0 &&
      trayUpdateTime >= sessionStartMs - 10000 &&
      trayUpdateTime <= sessionStartMs + 900000 &&
      (currentLayer <= 1 || Object.keys(slotDurations).length <= 1 || (prePrintTraySlot >= 1 && prePrintTraySlot <= 4 && activeTrayZeroIdx + 1 !== prePrintTraySlot)) &&
      (!basePrev.initialSlot || activeTrayZeroIdx + 1 === basePrev.initialSlot || (currentLayer === 0 && prog === 0 && printDuration < 15))
    );
    let initialTrayReloaded = basePrev.initialTrayReloaded;
    if (reloadedAtStartNow) {
      initialTrayReloaded = true;
    } else if (
      initialTrayReloaded === undefined &&
      passedStartPrep &&
      activeTrayZeroIdx >= 0 &&
      activeTrayZeroIdx <= 3 &&
      trayUpdateTime > 0 &&
      trayUpdateTime < sessionStartMs - 10000 &&
      Object.keys(slotDurations).length <= 1 &&
      (!basePrev.initialSlot || activeTrayZeroIdx + 1 === basePrev.initialSlot)
    ) {
      initialTrayReloaded = false;
    }
    let resolvedInitialSlot = basePrev.initialSlot;
    if (reloadedAtStartNow && activeSlot >= 1 && activeSlot <= 4 && (!basePrev.initialSlot || (currentLayer === 0 && prog === 0 && printDuration < 15))) {
      resolvedInitialSlot = Number(activeSlot);
    } else if (!resolvedInitialSlot && activeSlot >= 1 && activeSlot <= 4 && (passedStartPrep || reloadedAtStartNow)) {
      resolvedInitialSlot = Number(activeSlot);
    }
    const prevLayer = Number(basePrev.currentLayer || 0);
    const prevDur = Number(basePrev.printDuration || 0);
    const nextLayer = Math.max(currentLayer, prevLayer);
    const nextDur = Math.max(printDuration, prevDur);
    let layerEnteredAtLayer = 0;
    let layerEnteredAtDurSec = 0;
    let prevLayerLastDurSec = 0;
    let layerObservedCount = 0;
    if (nextLayer > 0 && nextLayer > prevLayer) {
      layerEnteredAtLayer = nextLayer;
      layerEnteredAtDurSec = nextDur;
      prevLayerLastDurSec = (prevLayer > 0 && nextLayer === prevLayer + 1) ? prevDur : 0;
      layerObservedCount = 1;
    } else if (nextLayer > 0 && nextLayer === prevLayer) {
      layerEnteredAtLayer = Number(basePrev.layerEnteredAtLayer || nextLayer);
      layerEnteredAtDurSec = Number(basePrev.layerEnteredAtDurSec || nextDur);
      prevLayerLastDurSec = Number(basePrev.prevLayerLastDurSec || 0);
      layerObservedCount = Number(basePrev.layerObservedCount || 1) + 1;
    }
    snaps[key] = {
      sessionId: basePrev.sessionId || basePrev.startedAt || basePrev.updatedAt || now,
      startedAtMs: sessionStartMs,
      fnUpdateTime: fnUpdateTime || Number(basePrev.fnUpdateTime || 0) || undefined,
      taskUuid: taskUuid || basePrev.taskUuid || undefined,
      fileCreateTime: fileCreateTime || basePrev.fileCreateTime || undefined,
      filename: filename || basePrev.filename || undefined,
      progress: prog > 0 && prog <= 100 ? Math.max(prog, Number(basePrev.progress || 0)) : Number(basePrev.progress || 0),
      currentLayer: nextLayer,
      totalLayer: totalLayer > 0 ? totalLayer : Number(basePrev.totalLayer || 0),
      printDuration: nextDur,
      totalDuration: totalDuration > 0 ? totalDuration : Number(basePrev.totalDuration || 0),
      ...(layerEnteredAtLayer > 0 ? {
        layerEnteredAtLayer,
        layerEnteredAtDurSec,
        ...(prevLayerLastDurSec > 0 ? { prevLayerLastDurSec } : {}),
        layerObservedCount
      } : {}),
      lastRemainingSec: nextRem || undefined,
      wasPaused: Boolean(basePrev.wasPaused || wasPaused),
      initialSlot: resolvedInitialSlot,
      ...(prePrintTraySlot !== undefined ? { prePrintTraySlot } : {}),
      ...(initialTrayReloaded !== undefined ? { initialTrayReloaded } : {}),
      activeSlot: activeSlot || basePrev.activeSlot || undefined,
      slotDurations: Object.keys(slotDurations).length > 0 ? slotDurations : undefined,
      reachedComplete: Boolean(prog >= 100),
      reachedStopped: false,
      firstIdleAt: 0,
      lastPrintingAt: now,
      updatedAt: now,
      finalized: false
    };
  } else if (prevSnap && !prevSnap.finalized && (
    Number(prevSnap.lastPrintingAt || 0) > 0 ||
    (isTerminalState && (Number(prevSnap.progress || 0) >= 2 || Number(prevSnap.currentLayer || 0) >= 2 || Number(prevSnap.printDuration || 0) >= 90 || printDuration > 0))
  )) {
    const idleAnchor = (fnUpdateTime > Number(prevSnap.lastPrintingAt || 0) && fnUpdateTime <= now) ? fnUpdateTime : now;
    const isFreshFromPrint = Number(prevSnap.lastPrintingAt || 0) > 0 && (now - Number(prevSnap.lastPrintingAt)) <= 600000;
    const prevLayer = Number(prevSnap.currentLayer || 0);
    const prevDur = Number(prevSnap.printDuration || 0);
    const nextLayer = Math.max(currentLayer, prevLayer);
    const nextDur = Math.max(printDuration, prevDur);
    const layerAdvFields = (nextLayer > 0 && nextLayer > prevLayer)
      ? {
          layerEnteredAtLayer: nextLayer,
          layerEnteredAtDurSec: nextDur,
          ...(prevLayer > 0 && nextLayer === prevLayer + 1 ? { prevLayerLastDurSec: prevDur } : {}),
          layerObservedCount: 1
        }
      : {};
    snaps[key] = {
      ...prevSnap,
      ...layerAdvFields,
      filename: filename || prevSnap.filename || undefined,
      progress: prog > 0 && prog <= 100 ? Math.max(prog, Number(prevSnap.progress || 0)) : Number(prevSnap.progress || 0),
      currentLayer: nextLayer,
      totalLayer: totalLayer > 0 ? totalLayer : Number(prevSnap.totalLayer || 0),
      printDuration: nextDur,
      totalDuration: totalDuration > 0 ? totalDuration : Number(prevSnap.totalDuration || 0),
      activeSlot: activeSlot || prevSnap.activeSlot || undefined,
      reachedComplete: Boolean(prevSnap.reachedComplete || (isReachedComplete && (isFreshFromPrint || Boolean(filename)))),
      reachedStopped: Boolean(prevSnap.reachedStopped || (isReachedStopped && (isFreshFromPrint || Boolean(filename)))),
      firstIdleAt: Number(prevSnap.firstIdleAt || idleAnchor),
      lastPrintingAt: Number(prevSnap.lastPrintingAt || prevSnap.updatedAt || now),
      updatedAt: now
    };
  }
}

function markSnapshotsFinalized(snaps, keys) {
  let updated = false;
  for (const k of keys) {
    if (snaps[k] && !snaps[k].finalized) {
      snaps[k].finalized = true;
      updated = true;
    }
  }
  return updated;
}

async function recoverMissingPrintsFromSnapshots(state, opts = {}) {
  const { sn = "", region = "intl", token = "", activePrintInfo = {}, newlyDeductedBySpool = null, nowMs = Date.now() } = opts;
  const snaps = state.liveSnapshotsByFile || {};
  const cache = state.fileMetaCache || {};
  const manualDeleted = new Set((state.manuallyDeletedTaskIds || []).map(String));
  const ignoredSet = new Set((state.ignoredCloudTaskIds || []).map(String));
  const maxPrintTs = Math.max(0, ...(state.prints || []).filter(p => p && p.entryType !== "purge").map(p => Number(p?.timestamp || 0)));

  const groups = new Map();
  let snapshotsUpdated = false;
  for (const [snapKey, snap] of Object.entries(snaps)) {
    if (!snap || typeof snap !== "object") continue;

    let resolvedFn = snap.filename || "";
    let ctimeSec = String(snap.fileCreateTime || "");
    if (snapKey.startsWith("ctime:")) {
      ctimeSec = snapKey.slice(6);
      const cm = cache[snapKey] || cache[snapKey + "000"];
      if (snap.filename && cm?.filename && normalizeFileKey(snap.filename) !== normalizeFileKey(cm.filename)) {
        if (!snap.finalized) {
          snap.finalized = true;
          snapshotsUpdated = true;
        }
        continue;
      }
      if (!resolvedFn && cm && cm.filename) resolvedFn = cm.filename;
    } else if (!resolvedFn) {
      resolvedFn = snapKey.replace(/::prev:\d+$/, "");
    }
    if (!resolvedFn) continue;

    const baseFilename = String(resolvedFn).split("/").pop().split("\\").pop();
    const fileKey = normalizeFileKey(baseFilename);
    if (!fileKey) continue;

    const fileMeta = findCachedFileMeta(state, resolvedFn, baseFilename, ctimeSec ? { file_create_time: ctimeSec } : null);
    if (!ctimeSec && fileMeta?.createTime) {
      ctimeSec = String(Math.floor(Number(fileMeta.createTime) / 1000));
    }

    const sessionTag = snap.sessionId ? String(snap.sessionId) : "legacy";
    const groupKey = `${fileKey}::${sessionTag}`;
    let g = groups.get(groupKey);
    if (!g) {
      g = {
        fileKey,
        baseFilename,
        resolvedFn,
        fileCreateTimeSec: ctimeSec,
        fileMeta,
        keys: [],
        sessionId: Number(snap.sessionId || 0),
        startedAtMs: 0,
        taskUuid: "",
        progress: 0,
        currentLayer: 0,
        totalLayer: 0,
        layerEnteredAtLayer: 0,
        layerEnteredAtDurSec: 0,
        prevLayerLastDurSec: 0,
        layerObservedCount: 0,
        printDuration: 0,
        totalDuration: 0,
        lastRemainingSec: 0,
        wasPaused: false,
        initialSlot: null,
        prePrintTraySlot: undefined,
        initialTrayReloaded: undefined,
        activeSlot: null,
        slotDurations: {},
        lastActiveMs: 0,
        firstIdleAt: 0,
        reachedComplete: false,
        reachedStopped: false,
        finalized: false
      };
      groups.set(groupKey, g);
    }

    g.keys.push(snapKey);
    if (!g.fileCreateTimeSec && ctimeSec) g.fileCreateTimeSec = ctimeSec;
    if (!g.fileMeta && fileMeta) g.fileMeta = fileMeta;
    const sStart = Number(snap.startedAtMs || snap.sessionId || 0);
    if (sStart > 0) g.startedAtMs = g.startedAtMs ? Math.min(g.startedAtMs, sStart) : sStart;
    if (!g.taskUuid && snap.taskUuid) g.taskUuid = String(snap.taskUuid);
    g.progress = Math.max(g.progress, Number(snap.progress || 0));
    const snapCurL = Number(snap.currentLayer || 0);
    if (snapCurL > g.currentLayer) {
      g.layerEnteredAtLayer = Number(snap.layerEnteredAtLayer || 0);
      g.layerEnteredAtDurSec = Number(snap.layerEnteredAtDurSec || 0);
      g.prevLayerLastDurSec = Number(snap.prevLayerLastDurSec || 0);
      g.layerObservedCount = Number(snap.layerObservedCount || 0);
    } else if (snapCurL > 0 && snapCurL === g.currentLayer && Number(snap.layerEnteredAtLayer || 0) === snapCurL) {
      if (!g.layerEnteredAtLayer || (Number(snap.layerEnteredAtDurSec || 0) > 0 && (!g.layerEnteredAtDurSec || Number(snap.layerEnteredAtDurSec) < g.layerEnteredAtDurSec))) {
        g.layerEnteredAtLayer = Number(snap.layerEnteredAtLayer);
        g.layerEnteredAtDurSec = Number(snap.layerEnteredAtDurSec || 0);
      }
      if (!g.prevLayerLastDurSec && Number(snap.prevLayerLastDurSec || 0) > 0) {
        g.prevLayerLastDurSec = Number(snap.prevLayerLastDurSec);
      }
      g.layerObservedCount = Math.max(g.layerObservedCount, Number(snap.layerObservedCount || 0));
    }
    g.currentLayer = Math.max(g.currentLayer, snapCurL);
    g.totalLayer = Math.max(g.totalLayer, Number(snap.totalLayer || 0));
    g.printDuration = Math.max(g.printDuration, Number(snap.printDuration || 0));
    g.totalDuration = Math.max(g.totalDuration, Number(snap.totalDuration || 0));
    const remSec = Number(snap.lastRemainingSec || 0);
    if (remSec > 0) g.lastRemainingSec = g.lastRemainingSec ? Math.min(g.lastRemainingSec, remSec) : remSec;
    if (snap.wasPaused) g.wasPaused = true;
    if (!g.initialSlot && snap.initialSlot >= 1 && snap.initialSlot <= 4) g.initialSlot = Number(snap.initialSlot);
    if (snap.prePrintTraySlot === -1) {
      g.prePrintTraySlot = -1;
    } else if (g.prePrintTraySlot === undefined && snap.prePrintTraySlot !== undefined) {
      g.prePrintTraySlot = snap.prePrintTraySlot;
    }
    if (snap.initialTrayReloaded === true) {
      g.initialTrayReloaded = true;
    } else if (g.initialTrayReloaded === undefined && snap.initialTrayReloaded === false) {
      g.initialTrayReloaded = false;
    }
    if (!g.activeSlot && snap.activeSlot >= 1 && snap.activeSlot <= 4) g.activeSlot = Number(snap.activeSlot);
    g.slotDurations = mergeSlotDurations(g.slotDurations, snap.slotDurations);
    g.lastActiveMs = Math.max(g.lastActiveMs, Number(snap.lastPrintingAt || snap.updatedAt || 0));
    g.firstIdleAt = Math.max(g.firstIdleAt, Number(snap.firstIdleAt || 0));
    if (snap.reachedComplete) g.reachedComplete = true;
    if (snap.reachedStopped) g.reachedStopped = true;
    if (snap.finalized) g.finalized = true;
  }

  let recoveredCount = 0;

  for (const g of groups.values()) {
    if (g.finalized) {
      if (markSnapshotsFinalized(snaps, g.keys)) snapshotsUpdated = true;
      continue;
    }

    const isSameActivePrint = activePrintInfo.isActivelyPrinting && (
      (activePrintInfo.taskUuid && g.taskUuid)
        ? activePrintInfo.taskUuid === g.taskUuid
        : (
            (!activePrintInfo.sessionId || !g.sessionId || Number(activePrintInfo.sessionId) === Number(g.sessionId)) && (
              (activePrintInfo.baseFilename && normalizeFileKey(activePrintInfo.baseFilename) === g.fileKey) ||
              (g.fileCreateTimeSec && activePrintInfo.fileCreateTime === g.fileCreateTimeSec)
            )
          )
    );
    if (isSameActivePrint) continue;

    const elapsedSinceActive = nowMs - g.lastActiveMs;
    const supersededByNewerActivity = Boolean(activePrintInfo.isActivelyPrinting) || maxPrintTs > g.lastActiveMs + 5000;
    if (!supersededByNewerActivity && elapsedSinceActive < 70000) {
      continue;
    }

    // Cancelled immediately or during pre-heating / homing / bed-leveling / first purge before real extrusion
    if (!g.reachedComplete && g.currentLayer < 2 && g.progress < 2) {
      if (markSnapshotsFinalized(snaps, g.keys)) snapshotsUpdated = true;
      continue;
    }

    const sessionStamp = g.sessionId || g.fileCreateTimeSec || Math.floor((g.lastActiveMs || nowMs) / 1000);
    const syntheticTaskId = `snap:${g.fileKey}:${sessionStamp}`;

    if (manualDeleted.has(syntheticTaskId) || ignoredSet.has(syntheticTaskId)) {
      if (markSnapshotsFinalized(snaps, g.keys)) snapshotsUpdated = true;
      continue;
    }

    const sessionStartAnchor = g.startedAtMs || g.sessionId || 0;
    const alreadyRecorded = (state.prints || []).some(p => {
      if (!p || p.entryType === "purge") return false;
      if (p.cloudTaskId === syntheticTaskId || p.snapshotTaskId === syntheticTaskId) return true;
      if (g.taskUuid && p.taskUuid && p.taskUuid === g.taskUuid) return true;
      if (g.taskUuid && p.taskUuid && p.taskUuid !== g.taskUuid) return false;
      if (normalizeFileKey(p.filename) !== g.fileKey) return false;
      if (!sessionStartAnchor) return true;
      const pTs = Number(p.timestamp || 0);
      return pTs >= sessionStartAnchor - 15000 && Math.abs(pTs - g.lastActiveMs) <= 2 * 3600 * 1000;
    });

    if (alreadyRecorded) {
      if (markSnapshotsFinalized(snaps, g.keys)) snapshotsUpdated = true;
      continue;
    }

    let fileMeta = g.fileMeta;
    if (!fileMeta && sn && token) {
      try {
        const singleFileResp = await matrixFetch(
          region,
          token,
          `/api/v1/device-management-server/local-file/filename?serialNo=${encodeURIComponent(sn)}&filename=${encodeURIComponent(g.baseFilename)}`,
          "GET"
        );
        if (singleFileResp?.data?.filename) {
          const f = singleFileResp.data;
          fileMeta = {
            filename: g.baseFilename,
            fullFilename: f.filename,
            totalFilamentUsed: Number(f.totalFilamentUsed ?? f.filamentUsed ?? 0),
            totalFilamentUsedLength: Number(f.totalFilamentUsedLength ?? 0),
            printTime: Number(f.printTime || 0),
            layer: Number(f.layer || 0),
            createTime: Number(f.createTime || 0),
            colorMap: f.colorMap || null,
            cachedAt: nowMs
          };
          state.fileMetaCache[f.filename] = fileMeta;
          state.fileMetaCache[g.fileKey] = fileMeta;
          if (fileMeta.createTime > 0) {
            state.fileMetaCache["ctime:" + fileMeta.createTime] = fileMeta;
            state.fileMetaCache["ctime:" + Math.floor(fileMeta.createTime / 1000)] = fileMeta;
          }
          snapshotsUpdated = true;
        }
      } catch {}
    }

    let isEstimatedFromTime = false;
    let totalFilamentUsedGrams = Number(fileMeta?.totalFilamentUsed ?? fileMeta?.totalFilamentUsedGrams ?? 0);
    if (totalFilamentUsedGrams <= 0) {
      const lenMm = Number(fileMeta?.totalFilamentUsedLength ?? 0);
      if (lenMm > 0) totalFilamentUsedGrams = round2((lenMm / 1000) * 2.98);
    }
    if (totalFilamentUsedGrams <= 0) {
      const slicerSec = parseSlicerTimeSecFromFilename(g.baseFilename);
      const estSec = slicerSec || g.printDuration;
      if (estSec > 0) {
        totalFilamentUsedGrams = estimateFilamentGramsFromDuration(estSec, g.baseFilename);
        isEstimatedFromTime = true;
      }
    }
    if (totalFilamentUsedGrams <= 0) continue;

    const effectiveTotalLayer = g.totalLayer || Number(fileMeta?.layer || 0);
    const estPrintSec = Number(fileMeta?.printTime || g.totalDuration || parseSlicerTimeSecFromFilename(g.baseFilename) || 0);
    const startMs = g.startedAtMs || g.sessionId || g.lastActiveMs;
    const endMs = g.firstIdleAt && g.firstIdleAt >= g.lastActiveMs
      ? g.firstIdleAt
      : (g.lastActiveMs + Math.min(65000, Math.max(0, nowMs - g.lastActiveMs)));
    const wallDurationSec = startMs > 0 && endMs > startMs ? Math.round((endMs - startMs) / 1000) : 0;

    const idleGapSec = endMs > g.lastActiveMs ? Math.round((endMs - g.lastActiveMs) / 1000) : 60;
    const remainingLayers = (effectiveTotalLayer > 0 && g.currentLayer > 0)
      ? Math.max(0, effectiveTotalLayer - g.currentLayer)
      : -1;
    const remContradictsComplete = g.lastRemainingSec > 0 && g.lastRemainingSec > Math.max(180, idleGapSec + 120);
    const wallLooksComplete = estPrintSec > 0 && !g.wasPaused && !remContradictsComplete && wallDurationSec >= estPrintSec * 0.94;
    const layersContradictComplete = effectiveTotalLayer >= 10 && g.currentLayer > 0 &&
      remainingLayers > Math.max(4, Math.ceil(effectiveTotalLayer * 0.05)) &&
      !(g.lastRemainingSec > 0 && g.lastRemainingSec <= idleGapSec + 90) &&
      g.progress < 97 &&
      !wallLooksComplete;
    const cannotBeComplete = Boolean(g.reachedStopped || remContradictsComplete || layersContradictComplete);

    const isComplete = g.reachedComplete || (
      !cannotBeComplete && (
        g.progress >= 95 ||
        (effectiveTotalLayer > 0 && g.currentLayer >= Math.max(2, effectiveTotalLayer - 2)) ||
        (g.lastRemainingSec > 0 && g.lastRemainingSec <= Math.max(90, idleGapSec + 45) && g.progress >= 85) ||
        (wallLooksComplete && g.progress >= 80) ||
        (estPrintSec > 0 && estPrintSec <= 360 && g.progress >= 70 && (
          g.printDuration + Math.min(90, idleGapSec + 15) >= estPrintSec * 0.90 ||
          wallLooksComplete
        ))
      )
    );

    const taskStatus = isComplete ? 1 : 3;
    const stoppedLayer = !isComplete && g.currentLayer > 0 ? Math.round(g.currentLayer) : 0;
    const knownTotalLayers = effectiveTotalLayer > 0 ? Math.round(effectiveTotalLayer) : 0;
    let progressPct = 100;
    if (!isComplete) {
      if (g.progress > 0 && g.progress < 100) {
        progressPct = Math.round(g.progress);
      } else if (effectiveTotalLayer > 0 && g.currentLayer > 0) {
        progressPct = Math.max(1, Math.min(99, Math.round((g.currentLayer / effectiveTotalLayer) * 100)));
      } else if (estPrintSec > 0 && g.printDuration > 240) {
        progressPct = Math.max(1, Math.min(99, Math.round(((g.printDuration - 240) / estPrintSec) * 100)));
      } else {
        if (markSnapshotsFinalized(snaps, g.keys)) snapshotsUpdated = true;
        continue;
      }
    }

    const timingHint = {
      printDuration: g.printDuration,
      layerEnteredAtLayer: g.layerEnteredAtLayer,
      layerEnteredAtDurSec: g.layerEnteredAtDurSec,
      prevLayerLastDurSec: g.prevLayerLastDurSec,
      layerObservedCount: g.layerObservedCount,
      progress: g.progress,
      lastPrintingAt: g.lastActiveMs,
      endTimeMs: endMs,
      wasPaused: g.wasPaused
    };
    const layerMatch = taskStatus !== 1 && stoppedLayer > 0
      ? lookupExactLayerGrams(state, g.baseFilename, stoppedLayer, knownTotalLayers, totalFilamentUsedGrams, fileMeta, timingHint)
      : null;
    const actualGrams = layerMatch ? layerMatch.exactGrams : round2((totalFilamentUsedGrams * progressPct) / 100);
    const evHint = g.fileCreateTimeSec ? { file_create_time: g.fileCreateTimeSec } : null;
    const printEndTs = endMs || g.lastActiveMs || nowMs;
    const snapHint = {
      initialSlot: g.initialSlot,
      activeSlot: g.activeSlot,
      slotDurations: g.slotDurations,
      startedAtMs: g.startedAtMs || undefined,
      ...(g.prePrintTraySlot !== undefined ? { prePrintTraySlot: g.prePrintTraySlot } : {}),
      ...(g.initialTrayReloaded !== undefined ? { initialTrayReloaded: g.initialTrayReloaded } : {})
    };
    const usageRes = layerMatch?.spoolUsages
      ? { spoolId: layerMatch.spoolUsages[0].spoolId, spoolUsages: layerMatch.spoolUsages, exactSlicerBreakdown: true, exactTotalGrams: layerMatch.exactGrams }
      : buildSpoolUsagesForPrint(
          state,
          actualGrams,
          snapHint,
          fileMeta,
          g.baseFilename,
          evHint,
          progressPct
        );
    if (layerMatch && !layerMatch.spoolUsages && usageRes) {
      if (Array.isArray(usageRes.spoolUsages) && usageRes.spoolUsages.length > 1) {
        const uSum = usageRes.spoolUsages.reduce((a, u) => a + Number(u.grams || 0), 0);
        if (uSum > 0) {
          usageRes.spoolUsages = usageRes.spoolUsages.map(u => ({
            spoolId: u.spoolId,
            grams: round2((Number(u.grams || 0) * layerMatch.exactGrams) / uSum)
          }));
          const diff = round2(layerMatch.exactGrams - usageRes.spoolUsages.reduce((a, u) => a + u.grams, 0));
          if (diff !== 0 && usageRes.spoolUsages[0]) {
            usageRes.spoolUsages[0].grams = Math.max(0, round2(usageRes.spoolUsages[0].grams + diff));
          }
          usageRes.exactTotalGrams = layerMatch.exactGrams;
        }
      }
      usageRes.exactSlicerBreakdown = false;
    }
    const baseFinalGrams = layerMatch
      ? layerMatch.exactGrams
      : (usageRes.exactSlicerBreakdown && usageRes.exactTotalGrams > 0
          ? usageRes.exactTotalGrams
          : actualGrams);
    const purgeInfo = resolveStartPurgeForNewPrint(state, usageRes, snapHint, fileMeta, printEndTs);
    const applied = applyStartPurgeToUsageResult(usageRes, baseFinalGrams, purgeInfo);
    const finalActualGrams = applied.finalActualGrams;
    const spoolId = applied.spoolId;
    const lastSlot = resolveLastSlotFromUsage(state, applied, snapHint);
    const usagesToDeduct = applied.spoolUsages || (spoolId && finalActualGrams > 0 ? [{ spoolId, grams: finalActualGrams }] : []);
    if (usagesToDeduct.length > 0) {
      adjustSpoolsForPrintUsages(state.spools, usagesToDeduct, -1, { newlyDeductedBySpool });
    }

    state.prints.unshift({
      id: "print-" + nowMs + "-" + Math.random().toString(36).slice(2, 6),
      cloudTaskId: syntheticTaskId,
      snapshotTaskId: syntheticTaskId,
      taskUuid: g.taskUuid || undefined,
      filename: g.baseFilename,
      status: taskStatus,
      spoolId,
      ...(lastSlot ? { lastSlot } : {}),
      ...(applied.spoolUsages ? { spoolUsages: applied.spoolUsages } : {}),
      ...(usageRes.exactSlicerBreakdown ? { exactSlicerBreakdown: true } : {}),
      ...(stoppedLayer > 0 ? { stoppedLayer } : {}),
      ...(knownTotalLayers > 0 ? { totalLayers: knownTotalLayers } : {}),
      ...(layerMatch ? { exactLayerGcode: true } : {}),
      ...(layerMatch && typeof layerMatch.layerFrac === "number" ? { stoppedLayerFrac: layerMatch.layerFrac } : {}),
      ...(applied.startPurgeGrams !== 0 ? { startPurgeGrams: applied.startPurgeGrams, startPurgeSpoolId: applied.startPurgeSpoolId } : {}),
      totalEstimatedGrams: round2(totalFilamentUsedGrams),
      progressPct,
      actualGrams: finalActualGrams,
      gramsDeducted: true,
      estimatedFromTime: isEstimatedFromTime,
      timestamp: printEndTs
    });

    markSnapshotsFinalized(snaps, g.keys);
    recoveredCount++;
    snapshotsUpdated = true;
  }

  return { recoveredCount, snapshotsUpdated };
}

function getPrintSpoolUsages(print) {
  if (!print) return [];
  if (Array.isArray(print.spoolUsages) && print.spoolUsages.length > 0) {
    return print.spoolUsages
      .filter(u => u && u.spoolId && Number(u.grams || 0) > 0)
      .map(u => ({ spoolId: String(u.spoolId), grams: round2(Number(u.grams)) }));
  }
  if (print.spoolId && Number(print.actualGrams || 0) > 0) {
    return [{ spoolId: String(print.spoolId), grams: round2(Number(print.actualGrams)) }];
  }
  return [];
}

function adjustSpoolsForPrintUsages(spools, usages, sign, opts = {}) {
  if (!Array.isArray(spools) || !Array.isArray(usages) || usages.length === 0) return;
  for (const u of usages) {
    if (!u || !u.spoolId || !(Number(u.grams || 0) > 0)) continue;
    const target = spools.find(s => s.id === u.spoolId);
    if (!target) continue;
    if (opts.respectUserEditedAt && opts.printTimestamp && Number(opts.printTimestamp) < Number(target.userEditedAt || 0)) {
      continue;
    }
    const g = Number(u.grams);
    target.remainingWeight = Math.max(0, round2(Number(target.remainingWeight || 0) + sign * g));
    if (opts.newlyDeductedBySpool) {
      opts.newlyDeductedBySpool[target.id] = round2((opts.newlyDeductedBySpool[target.id] || 0) - sign * g);
    }
  }
}

function mergeSlotDurations(a, b) {
  const out = {};
  for (const src of [a, b]) {
    if (!src || typeof src !== "object") continue;
    for (let s = 1; s <= 4; s++) {
      const k = String(s);
      const val = Number(src[k] || 0);
      if (val > Number(out[k] || 0)) out[k] = val;
    }
  }
  return out;
}

function getDominantSlotFromDurations(slotDurations) {
  if (!slotDurations || typeof slotDurations !== "object") return null;
  let bestSlot = null;
  let bestSec = 0;
  for (let s = 1; s <= 4; s++) {
    const sec = Number(slotDurations[String(s)] || 0);
    if (sec > bestSec) {
      bestSec = sec;
      bestSlot = s;
    }
  }
  return bestSec > 0 ? bestSlot : null;
}

function resolveSlotForPrint(state, fileMeta, filename, ev = null) {
  const baseFilename = String(filename || "").split("/").pop().split("\\").pop();
  const snap = getLiveSnapshotForTask(state, filename, baseFilename, ev);

  // 1. Prefer dominant slot actually tracked while printing
  const dominantSlot = getDominantSlotFromDurations(snap?.slotDurations);
  if (dominantSlot >= 1 && dominantSlot <= 4) {
    return dominantSlot;
  }

  // 2. Prefer live active slot captured while printing (always beats colorMap[0])
  if (snap && snap.activeSlot >= 1 && snap.activeSlot <= 4) {
    return Number(snap.activeSlot);
  }

  // 3. Fallback to colorMap from Elegoo Slicer / printer file metadata
  if (fileMeta && fileMeta.colorMap) {
    try {
      const cmap = typeof fileMeta.colorMap === "string" ? JSON.parse(fileMeta.colorMap) : fileMeta.colorMap;
      if (Array.isArray(cmap) && cmap.length > 0) {
        const tRaw = cmap[0].t;
        const tSlot = tRaw !== undefined && Number(tRaw) >= 0 && Number(tRaw) <= 3 ? Number(tRaw) + 1 : null;

        if (cmap[0].color) {
          if (tSlot) {
            const tSpool = state.spools.find(s => Number(s.slot) === tSlot);
            if (tSpool && areColorsEquivalentOnCanvas(tSpool.color, cmap[0].color)) {
              return tSlot;
            }
          }
          const matchByColor = state.spools.find(
            s => s.slot >= 1 && s.slot <= 4 && areColorsEquivalentOnCanvas(s.color, cmap[0].color)
          );
          if (matchByColor) return Number(matchByColor.slot);
        }

        if (tSlot) return tSlot;
      }
    } catch {}
  }

  // 4. Fallback to lastActiveSlot
  if (state.lastActiveSlot >= 1 && state.lastActiveSlot <= 4) {
    return Number(state.lastActiveSlot);
  }

  return 1;
}

function buildSpoolUsagesForPrint(state, totalActualGrams, snap, fileMeta, filename, ev = null, progressPct = 100) {
  const totalGrams = round2(Number(totalActualGrams || 0));

  // Priority #1: Exact per-filament breakdown from Elegoo Slicer start_upload logs (includes flushing volumes)
  const rawBreakdown = Array.isArray(fileMeta?.filamentBreakdown) ? fileMeta.filamentBreakdown : null;
  if (rawBreakdown && rawBreakdown.length > 0) {
    const validEntries = rawBreakdown.filter(e => e && Number(e.slot) >= 1 && Number(e.slot) <= 4 && Number(e.grams) > 0);
    if (validEntries.length > 0) {
      const rawSum = validEntries.reduce((a, e) => a + Number(e.grams), 0);
      const pctNum = Number(progressPct);
      let scale = 1;
      if (Number.isFinite(pctNum) && pctNum > 0 && pctNum < 100) {
        scale = pctNum / 100;
      } else if (totalGrams > 0 && Math.abs(rawSum - totalGrams) > Math.max(0.5, totalGrams * 0.05)) {
        scale = totalGrams / rawSum;
      }
      const bySpool = new Map();
      for (const entry of validEntries) {
        const scaledGrams = round2(Number(entry.grams) * scale);
        if (scaledGrams <= 0) continue;
        const sp = state.spools.find(s => Number(s.slot) === Number(entry.slot)) || state.spools[0];
        if (!sp) continue;
        bySpool.set(sp.id, round2((bySpool.get(sp.id) || 0) + scaledGrams));
      }
      const usages = Array.from(bySpool.entries())
        .map(([spoolId, grams]) => ({ spoolId, grams }))
        .filter(u => u.grams > 0)
        .sort((a, b) => b.grams - a.grams);
      if (usages.length > 0) {
        const exactTotalGrams = round2(usages.reduce((a, u) => a + u.grams, 0));
        return {
          spoolId: usages[0].spoolId,
          spoolUsages: usages.length > 1 ? usages : undefined,
          exactTotalGrams,
          exactSlicerBreakdown: true
        };
      }
    }
  }

  // Priority #2: Proportional split by tracked slotDurations during printing
  const rawDurs = snap?.slotDurations && typeof snap.slotDurations === "object" ? snap.slotDurations : null;
  if (rawDurs && totalGrams > 0) {
    let entries = [];
    for (let s = 1; s <= 4; s++) {
      const sec = Number(rawDurs[String(s)] || 0);
      if (sec > 0) entries.push([s, sec]);
    }
    if (entries.length >= 2) {
      const sumAll = entries.reduce((acc, [, sec]) => acc + sec, 0);
      entries = entries.filter(([, sec]) => !(sec < 20 && sec / sumAll < 0.01));
    }
    if (entries.length >= 2) {
      const totalSec = entries.reduce((acc, [, sec]) => acc + sec, 0);
      const rawAlloc = entries.map(([slotNum, sec]) => ({
        slotNum,
        grams: round2((totalGrams * sec) / totalSec)
      }));
      const allocSum = round2(rawAlloc.reduce((a, x) => a + x.grams, 0));
      const diff = round2(totalGrams - allocSum);
      if (diff !== 0) {
        let largest = rawAlloc[0];
        for (const item of rawAlloc) {
          if (item.grams > largest.grams) largest = item;
        }
        largest.grams = Math.max(0, round2(largest.grams + diff));
      }
      const bySpool = new Map();
      for (const item of rawAlloc) {
        if (item.grams <= 0) continue;
        const sp = state.spools.find(s => Number(s.slot) === item.slotNum) || state.spools[0];
        if (!sp) continue;
        bySpool.set(sp.id, round2((bySpool.get(sp.id) || 0) + item.grams));
      }
      const usages = Array.from(bySpool.entries())
        .map(([spoolId, grams]) => ({ spoolId, grams }))
        .filter(u => u.grams > 0)
        .sort((a, b) => b.grams - a.grams);
      if (usages.length >= 2) {
        return { spoolId: usages[0].spoolId, spoolUsages: usages };
      }
    }
  }
  const slotUsed = resolveSlotForPrint(state, fileMeta, filename, ev) || snap?.activeSlot || 1;
  const targetSpool = state.spools.find(s => Number(s.slot) === Number(slotUsed)) || state.spools[0];
  return { spoolId: targetSpool ? targetSpool.id : "", spoolUsages: undefined };
}

function reconcileExistingPrintsAndSpools(state, newlyDeductedBySpool = null) {
  let changed = false;
  const manualDeleted = new Set((state.manuallyDeletedTaskIds || []).map(String));
  const defaultIgnored = new Set(DEFAULT_IGNORED_OLD_TASK_IDS);

  // Recover any recent tasks that were accidentally ignored due to missing local-file metadata
  if (Array.isArray(state.ignoredCloudTaskIds)) {
    const cleanedIgnored = state.ignoredCloudTaskIds.filter(id => {
      const sid = String(id);
      return defaultIgnored.has(sid) || manualDeleted.has(sid);
    });
    if (cleanedIgnored.length !== state.ignoredCloudTaskIds.length) {
      state.ignoredCloudTaskIds = cleanedIgnored;
      changed = true;
    }
  }

  // Self-heal snapshot prints falsely marked Completed (100%) when live snapshot proved significant remaining time
  const snapValues = Object.values(state.liveSnapshotsByFile || {});
  for (const p of state.prints || []) {
    if (!p || p.entryType === "purge" || p.userEditedPrint || !String(p.cloudTaskId || "").startsWith("snap:") || Number(p.status) !== 1) continue;
    const matchedSnap = snapValues.find(s => s && typeof s === "object" && (
      (p.taskUuid && s.taskUuid && s.taskUuid === p.taskUuid) ||
      (s.sessionId && String(p.cloudTaskId).endsWith(":" + s.sessionId))
    ));
    if (!matchedSnap || matchedSnap.reachedComplete) continue;
    const snapIdleGap = Number(matchedSnap.firstIdleAt || 0) > Number(matchedSnap.lastPrintingAt || 0)
      ? Math.round((Number(matchedSnap.firstIdleAt) - Number(matchedSnap.lastPrintingAt)) / 1000)
      : 60;
    const snapProg = Number(matchedSnap.progress || 0);
    if (Number(matchedSnap.lastRemainingSec || 0) > Math.max(180, snapIdleGap + 120) && snapProg > 0 && snapProg < 95) {
      const newPct = Math.round(snapProg);
      const fm = findCachedFileMeta(state, p.filename, p.filename, null);
      const baseGrams = Number(fm?.totalFilamentUsed ?? p.totalEstimatedGrams ?? p.actualGrams ?? 0);
      const newPrintGrams = round2((baseGrams * newPct) / 100);
      const purgeGrams = round2(Number(p.startPurgeGrams || 0));
      const purgeSpoolId = String(p.startPurgeSpoolId || p.spoolId || "");
      const prevActual = Number(p.actualGrams || 0);
      const prevPrintGrams = Math.max(0, round2(prevActual - purgeGrams));
      const oldUsages = p.gramsDeducted ? getPrintSpoolUsages(p) : [];
      const newActual = Math.max(0.1, round2(newPrintGrams + purgeGrams));
      const refund = round2(prevActual - newActual);
      p.status = 3;
      p.progressPct = newPct;
      if (Array.isArray(p.spoolUsages) && p.spoolUsages.length > 0 && prevPrintGrams > 0) {
        const baseScaled = p.spoolUsages.map(u => {
          const baseU = u.spoolId === purgeSpoolId ? Math.max(0, Number(u.grams || 0) - purgeGrams) : Number(u.grams || 0);
          return {
            spoolId: u.spoolId,
            grams: round2((baseU * newPrintGrams) / prevPrintGrams)
          };
        });
        const sumScaled = round2(baseScaled.reduce((a, x) => a + x.grams, 0));
        const diffScaled = round2(newPrintGrams - sumScaled);
        if (diffScaled !== 0 && baseScaled[0]) {
          baseScaled[0].grams = Math.max(0, round2(baseScaled[0].grams + diffScaled));
        }
        const applied = applyStartPurgeToUsageResult(
          { spoolId: baseScaled[0]?.spoolId || p.spoolId, spoolUsages: baseScaled.filter(u => u.grams > 0) },
          newPrintGrams,
          purgeGrams !== 0 ? { grams: purgeGrams, spoolId: purgeSpoolId } : null
        );
        p.actualGrams = applied.finalActualGrams;
        p.spoolId = applied.spoolId;
        if (applied.spoolUsages) p.spoolUsages = applied.spoolUsages;
        else delete p.spoolUsages;
      } else {
        p.actualGrams = newActual;
      }
      if (p.gramsDeducted && refund > 0) {
        const newUsages = getPrintSpoolUsages(p);
        adjustSpoolsForPrintUsages(state.spools, oldUsages, +1, { newlyDeductedBySpool });
        adjustSpoolsForPrintUsages(state.spools, newUsages, -1, { newlyDeductedBySpool });
      }
      changed = true;
    }
  }

  // Reconcile existing prints that have not yet been verified as deducted (e.g. due to prior isBackgroundSync bug)
  for (const p of state.prints || []) {
    if (!p || p.entryType === "purge" || p.gramsDeducted) continue;

    const fileMeta = (!p.spoolManuallyEdited || Number(p.actualGrams || 0) <= 0)
      ? findCachedFileMeta(state, p.filename, p.filename, null)
      : null;

    // Recalculate zero-gram un-deducted prints if fileMeta or filename duration estimate is available
    if (Number(p.actualGrams || 0) <= 0) {
      let recoveredGrams = 0;
      const metaGrams = Number(fileMeta?.totalFilamentUsed ?? fileMeta?.totalFilamentUsedGrams ?? 0);
      if (metaGrams > 0) {
        recoveredGrams = round2(metaGrams);
      } else {
        const durSec = parseSlicerTimeSecFromFilename(p.filename) || Number(p.duration || 0);
        if (durSec > 0) {
          recoveredGrams = round2(estimateFilamentGramsFromDuration(durSec, p.filename));
        }
      }
      if (recoveredGrams > 0) {
        p.totalEstimatedGrams = recoveredGrams;
        p.actualGrams = recoveredGrams;
        changed = true;
      }
    }

    // Re-evaluate target spool if it wasn't manually edited and fileMeta is available
    if (!p.spoolManuallyEdited && p.cloudTaskId && !String(p.cloudTaskId).startsWith("manual-")) {
      if (fileMeta) {
        const resolvedSlot = resolveSlotForPrint(state, fileMeta, p.filename, null);
        const resolvedSpool = state.spools.find(s => Number(s.slot) === Number(resolvedSlot));
        if (resolvedSpool && resolvedSpool.id !== p.spoolId) {
          p.spoolId = resolvedSpool.id;
          changed = true;
        }
      }
    }

    const usagesToDeduct = getPrintSpoolUsages(p);
    if (usagesToDeduct.length > 0) {
      adjustSpoolsForPrintUsages(state.spools, usagesToDeduct, -1, { newlyDeductedBySpool });
      p.gramsDeducted = true;
      changed = true;
    } else {
      const spool = state.spools.find(s => s.id === p.spoolId) || state.spools[0];
      if (spool) {
        p.gramsDeducted = true;
        changed = true;
      }
    }
  }

  // Self-heal single-color stopped prints where syncSlicerUploadsIntoFileMetaCache overwrote exactLayerGcode with linear progressPct%
  for (const p of state.prints || []) {
    if (
      !p || p.entryType === "purge" || p.userEditedPrint || p.spoolManuallyEdited ||
      !p.exactLayerGcode || !p.exactSlicerBreakdown || Array.isArray(p.spoolUsages) ||
      Number(p.status) === 1 || !(Number(p.stoppedLayer || 0) > 0) || !(Number(p.totalEstimatedGrams || 0) > 0)
    ) continue;
    const purgeG = round2(Number(p.startPurgeGrams || 0));
    const naiveTotal = round2(round2((Number(p.totalEstimatedGrams) * Number(p.progressPct || 0)) / 100) + purgeG);
    if (Math.abs(Number(p.actualGrams || 0) - naiveTotal) > 0.15) continue;
    const lm = lookupExactLayerGrams(state, p.filename, Number(p.stoppedLayer), Number(p.totalLayers || 0), Number(p.totalEstimatedGrams), null);
    if (!lm || !(lm.exactGrams > 0)) continue;
    let baseExact = lm.exactGrams;
    if (typeof p.stoppedLayerFrac === "number" && p.stoppedLayerFrac >= 0 && p.stoppedLayerFrac < 1) {
      const prevLm = Number(p.stoppedLayer) > 1
        ? lookupExactLayerGrams(state, p.filename, Number(p.stoppedLayer) - 1, Number(p.totalLayers || 0), Number(p.totalEstimatedGrams), null)
        : null;
      const prevG = prevLm ? prevLm.exactGrams : 0;
      baseExact = round2(prevG + (lm.exactGrams - prevG) * p.stoppedLayerFrac);
    }
    const expectedTotal = Math.max(0.1, round2(baseExact + purgeG));
    if (Math.abs(Number(p.actualGrams || 0) - expectedTotal) >= 0.25) {
      const oldUsages = p.gramsDeducted ? getPrintSpoolUsages(p) : [];
      p.actualGrams = expectedTotal;
      delete p.exactSlicerBreakdown;
      if (p.gramsDeducted) {
        adjustSpoolsForPrintUsages(state.spools, oldUsages, +1, { newlyDeductedBySpool });
        adjustSpoolsForPrintUsages(state.spools, getPrintSpoolUsages(p), -1, { newlyDeductedBySpool });
      }
      changed = true;
    }
  }

  return changed;
}

async function tryRefreshElegooToken(env, accountKey, state) {
  const refreshTok = String(state?.auth?.refreshToken || "").trim();
  if (!refreshTok) return null;
  const region = state?.auth?.region || "intl";
  try {
    const resp = await fetch(`${getMatrixBaseUrl(region)}/api/v1/account-center-server/account-auth/token/refresh`, {
      method: "POST",
      headers: getMatrixHeaders(""),
      body: JSON.stringify({ clientId: "Slicer", refreshToken: refreshTok })
    });
    const data = await resp.json();
    const newToken = String(data?.data?.token || data?.data?.accessToken || "").trim();
    if (!newToken) return null;
    const newRefresh = String(data?.data?.refreshToken || refreshTok).trim();
    state.auth = state.auth || {};
    state.auth.token = newToken;
    state.auth.refreshToken = newRefresh;
    state.validTokens = Array.from(new Set([...(state.validTokens || []), newToken])).slice(-25);
    await saveDbStateForAccount(env, accountKey, state);
    return newToken;
  } catch {
    return null;
  }
}

function recoverMissedPrintsFromFileCache(state, opts = {}) {
  const { activePrintInfo = {}, newlyDeductedBySpool = null, nowMs = Date.now() } = opts;
  let baselineUpdated = false;

  if (!state.fileRecoveryBaselineMs || Number(state.fileRecoveryBaselineMs) <= 0) {
    const hasHistory =
      (Array.isArray(state.prints) && state.prints.length > 0) ||
      Object.keys(state.liveSnapshotsByFile || {}).length > 0;
    if (hasHistory) {
      const spoolTimes = (state.spools || []).map(s => Number(s?.createdAt || 0)).filter(t => t > 0);
      const minSpoolCreated = spoolTimes.length > 0 ? Math.min(...spoolTimes) : 0;
      state.fileRecoveryBaselineMs = Math.max(minSpoolCreated, nowMs - 7 * 86400 * 1000);
    } else {
      state.fileRecoveryBaselineMs = nowMs;
    }
    baselineUpdated = true;
  }

  const baselineMs = Number(state.fileRecoveryBaselineMs || 0);
  const manualDeleted = new Set((state.manuallyDeletedTaskIds || []).map(String));
  const ignoredSet = new Set((state.ignoredCloudTaskIds || []).map(String));

  const uniqueMap = new Map();
  for (const entry of Object.values(state.fileMetaCache || {})) {
    if (!entry || !entry.filename) continue;
    const baseFilename = String(entry.filename).split("/").pop().split("\\").pop();
    const fileKey = normalizeFileKey(baseFilename);
    if (!fileKey) continue;
    const rawCt = Number(entry.createTime || 0);
    const createTimeMs = rawCt > 1e12 ? rawCt : (rawCt > 1e9 ? rawCt * 1000 : 0);
    if (createTimeMs <= 0) continue;
    const createTimeSec = Math.floor(createTimeMs / 1000);
    const dedupKey = `${fileKey}::${createTimeSec}`;
    if (!uniqueMap.has(dedupKey)) {
      uniqueMap.set(dedupKey, { entry, baseFilename, fileKey, createTimeMs, createTimeSec });
    }
  }

  const candidates = Array.from(uniqueMap.values()).sort((a, b) => a.createTimeMs - b.createTimeMs);
  if (candidates.length === 0) return { recoveredCount: 0, baselineUpdated };

  const allStartTimestamps = [];
  for (const c of candidates) allStartTimestamps.push(c.createTimeMs);
  for (const s of Object.values(state.liveSnapshotsByFile || {})) {
    if (!s || typeof s !== "object") continue;
    const st = Number(s.startedAtMs || s.sessionId || 0);
    if (st > 0) allStartTimestamps.push(st);
  }
  for (const p of state.prints || []) {
    if (!p || p.entryType === "purge") continue;
    const fm = findCachedFileMeta(state, p.filename, p.filename, null);
    const estSec = Number(fm?.printTime || parseSlicerTimeSecFromFilename(p.filename) || 0);
    const st = Number(p.timestamp || 0) - estSec * 1000;
    if (st > 0) allStartTimestamps.push(st);
  }

  const snapEntries = Object.entries(state.liveSnapshotsByFile || {});
  let recoveredCount = 0;

  for (const cand of candidates) {
    if (cand.createTimeMs <= baselineMs) continue;

    const syntheticTaskId = `file:${cand.fileKey}:${cand.createTimeSec}`;
    if (manualDeleted.has(syntheticTaskId) || ignoredSet.has(syntheticTaskId)) continue;

    const isSameActivePrint = activePrintInfo.isActivelyPrinting && (
      (activePrintInfo.baseFilename && normalizeFileKey(activePrintInfo.baseFilename) === cand.fileKey) ||
      (activePrintInfo.fileCreateTime && String(activePrintInfo.fileCreateTime) === String(cand.createTimeSec))
    );
    if (isSameActivePrint) continue;

    const estPrintSec = Number(cand.entry.printTime || parseSlicerTimeSecFromFilename(cand.baseFilename) || 0);
    if (nowMs < cand.createTimeMs + Math.max(180, estPrintSec) * 1000 + 180000) continue;

    const hasMatchingSnap = snapEntries.some(([k, s]) => {
      if (!s || typeof s !== "object") return false;
      if (String(s.fileCreateTime || "") === String(cand.createTimeSec)) return true;
      if (k === `ctime:${cand.createTimeSec}` || k === `ctime:${cand.createTimeMs}`) return true;
      const rawKey = k.replace(/::prev:\d+$/, "");
      const snapFileKey = normalizeFileKey(String(s.filename || rawKey).split("/").pop().split("\\").pop());
      if (snapFileKey !== cand.fileKey) return false;
      const snapTs = Number(s.startedAtMs || s.sessionId || s.lastPrintingAt || s.updatedAt || 0);
      if (snapTs <= 0) return false;
      const windowEnd = cand.createTimeMs + Math.max(estPrintSec * 2500, 4 * 3600 * 1000);
      return snapTs >= cand.createTimeMs - 120000 && snapTs <= windowEnd;
    });
    if (hasMatchingSnap) continue;

    const hasMatchingPrint = (state.prints || []).some(p => {
      if (!p || p.entryType === "purge") return false;
      if (p.cloudTaskId === syntheticTaskId || p.snapshotTaskId === syntheticTaskId) return true;
      if (normalizeFileKey(p.filename) !== cand.fileKey) return false;
      const pTs = Number(p.timestamp || 0);
      const windowEnd = cand.createTimeMs + Math.max(estPrintSec * 2500, 6 * 3600 * 1000);
      return pTs >= cand.createTimeMs - 120000 && pTs <= windowEnd;
    });
    if (hasMatchingPrint) continue;

    let nextStartMs = Infinity;
    for (const t of allStartTimestamps) {
      if (t > cand.createTimeMs + 5000 && t < nextStartMs) nextStartMs = t;
    }
    const gapSec = Number.isFinite(nextStartMs) ? Math.round((nextStartMs - cand.createTimeMs) / 1000) : Infinity;
    const preheatCutoffSec = estPrintSec > 0
      ? Math.min(240, Math.max(90, Math.round(estPrintSec * 0.25)))
      : 240;

    if (gapSec <= preheatCutoffSec + 60) continue;

    let taskStatus = 1;
    let progressPct = 100;
    let endMs = Math.min(nowMs - 60000, cand.createTimeMs + (estPrintSec > 0 ? (estPrintSec + 180) * 1000 : 600000));
    if (estPrintSec > 0 && gapSec < estPrintSec * 0.90) {
      taskStatus = 3;
      progressPct = Math.max(1, Math.min(99, Math.round(((gapSec - preheatCutoffSec) / estPrintSec) * 100)));
      endMs = cand.createTimeMs + gapSec * 1000;
    }

    let isEstimatedFromTime = false;
    let totalFilamentUsedGrams = Number(cand.entry.totalFilamentUsed ?? cand.entry.totalFilamentUsedGrams ?? 0);
    if (totalFilamentUsedGrams <= 0) {
      const lenMm = Number(cand.entry.totalFilamentUsedLength ?? 0);
      if (lenMm > 0) totalFilamentUsedGrams = round2((lenMm / 1000) * 2.98);
    }
    if (totalFilamentUsedGrams <= 0 && estPrintSec > 0) {
      totalFilamentUsedGrams = estimateFilamentGramsFromDuration(estPrintSec, cand.baseFilename);
      isEstimatedFromTime = true;
    }
    if (totalFilamentUsedGrams <= 0) continue;

    const actualGrams = round2((totalFilamentUsedGrams * progressPct) / 100);
    const slotUsed = resolveSlotForPrint(state, cand.entry, cand.baseFilename, { file_create_time: String(cand.createTimeSec) }) || 1;
    const targetSpool = state.spools.find(s => Number(s.slot) === Number(slotUsed)) || state.spools[0];
    const baseUsage = { spoolId: targetSpool ? targetSpool.id : "", spoolUsages: undefined };
    const purgeInfo = resolveStartPurgeForNewPrint(state, baseUsage, null, cand.entry, endMs);
    const applied = applyStartPurgeToUsageResult(baseUsage, actualGrams, purgeInfo);
    const spoolId = applied.spoolId;
    const finalActualGrams = applied.finalActualGrams;
    const lastSlot = resolveLastSlotFromUsage(state, applied, null);
    const usagesToDeduct = applied.spoolUsages || (spoolId && finalActualGrams > 0 ? [{ spoolId, grams: finalActualGrams }] : []);
    if (usagesToDeduct.length > 0) {
      adjustSpoolsForPrintUsages(state.spools, usagesToDeduct, -1, { newlyDeductedBySpool });
    }

    state.prints.unshift({
      id: "print-" + nowMs + "-" + Math.random().toString(36).slice(2, 6),
      cloudTaskId: syntheticTaskId,
      snapshotTaskId: syntheticTaskId,
      filename: cand.baseFilename,
      status: taskStatus,
      spoolId,
      ...(lastSlot ? { lastSlot } : {}),
      ...(applied.spoolUsages ? { spoolUsages: applied.spoolUsages } : {}),
      ...(applied.startPurgeGrams !== 0 ? { startPurgeGrams: applied.startPurgeGrams, startPurgeSpoolId: applied.startPurgeSpoolId } : {}),
      totalEstimatedGrams: round2(totalFilamentUsedGrams),
      progressPct,
      actualGrams: finalActualGrams,
      gramsDeducted: true,
      estimatedFromTime: isEstimatedFromTime,
      timestamp: endMs
    });

    recoveredCount++;
  }

  return { recoveredCount, baselineUpdated };
}

/**
 * Syncs a single user's Elegoo Cloud account in the background
 */
async function syncAccountWithElegooCloud(env, accountKey) {
  const state = await getDbStateForAccount(env, accountKey);
  if (!state?.auth?.loggedIn || !state?.auth?.token) return { synced: false };

  const baseUpdatedAt = Number(state.updatedAt || 0);
  const newlyDeductedBySpool = {};
  const region = state.auth.region || "intl";
  let token = state.auth.token;
  let sn = state.selectedPrinterSn;
  let changed = false;

  if (!sn) {
    let devResp = await matrixFetch(region, token, "/api/v1/device-management-server/device/list", "GET");
    if (devResp && (devResp.code === 401 || devResp.code === "401")) {
      const refreshed = await tryRefreshElegooToken(env, accountKey, state);
      if (refreshed) {
        token = refreshed;
        devResp = await matrixFetch(region, token, "/api/v1/device-management-server/device/list", "GET");
      }
    }
    if (devResp?.data?.length > 0) {
      sn = devResp.data[0].serialNo;
      state.selectedPrinterSn = sn;
      changed = true;
    }
  }
  if (!sn) return { synced: false };

  state.fileMetaCache = state.fileMetaCache || {};
  state.liveSnapshotsByFile = state.liveSnapshotsByFile || {};
  state.ignoredCloudTaskIds = state.ignoredCloudTaskIds || [...DEFAULT_IGNORED_OLD_TASK_IDS];
  state.manuallyDeletedTaskIds = state.manuallyDeletedTaskIds || [];
  state.spools = state.spools || [];
  state.prints = state.prints || [];

  ensureFourCanvasSlotsExist(state);
  if (reconcileExistingPrintsAndSpools(state, newlyDeductedBySpool)) {
    changed = true;
  }

  let activePrintInfo = { isActivelyPrinting: false, baseFilename: "", fileCreateTime: "", taskUuid: "", sessionId: 0 };

  // 1. Live Report Data (unpacked from Elegoo Cloud report-data/list object)
  let reportResp = await matrixFetch(
    region,
    token,
    `/api/v1/device-management-server/device/report-data/list?deviceCode=${encodeURIComponent(sn)}`,
    "GET"
  );
  if (reportResp && (reportResp.code === 401 || reportResp.code === "401")) {
    const refreshed = await tryRefreshElegooToken(env, accountKey, state);
    if (refreshed) {
      token = refreshed;
      reportResp = await matrixFetch(
        region,
        token,
        `/api/v1/device-management-server/device/report-data/list?deviceCode=${encodeURIComponent(sn)}`,
        "GET"
      );
    }
  }

  if (reportResp && reportResp.data) {
    const map = unpackCloudReportData(reportResp.data);
    const ms = map.machine_status || {};
    const ps = map.print_status || {};
    const ci = map.canvas_info || {};

    const bootAt = extractPrinterBootTimestamp(map?._updateTimes);
    if (bootAt > Number(state.lastPrinterBootAt || 0)) {
      state.lastPrinterBootAt = bootAt;
      changed = true;
    }

    const trayUpdateTime = Number(map?._updateTimes?.canvas_info?.active_tray_id || 0);
    let activeTrayZeroIdx = -2;
    if (ci.active_tray_id !== undefined && ci.active_tray_id !== "") {
      activeTrayZeroIdx = Number(ci.active_tray_id);
    }
    if (activeTrayZeroIdx >= 0 && activeTrayZeroIdx <= 3) {
      state.lastActiveSlot = activeTrayZeroIdx + 1;
      state.lastActiveSlotAt = Date.now();
      changed = true;
    }

    const progress = Number(ms.progress ?? ps.progress ?? 0);
    const currentLayer = Number(ps.current_layer ?? 0);
    const totalLayer = Number(ps.total_layer ?? 0);
    const printDuration = Number(ps.print_duration ?? 0);
    const totalDuration = Number(ps.total_duration ?? 0);
    const rawRem = ps.remaining_time_sec;
    const remainingTimeSec = (rawRem !== undefined && rawRem !== null && rawRem !== "") ? Number(rawRem) : -1;
    const fileCreateTime = String(ps.file_create_time || "").trim();
    const taskUuid = String(ps.uuid || "").trim();
    const fnUpdateTime = Number(map?._updateTimes?.print_status?.filename || 0);
    const fctUpdateTime = Number(map?._updateTimes?.print_status?.file_create_time || 0);
    const rawState = String(ps.state || "").trim().toLowerCase();
    const machStatus = String(ms.status ?? "").trim();
    const wasPaused = rawState === "pause" || rawState === "paused";
    const hasException = (() => {
      try {
        const ex = ms.exception_status;
        return Array.isArray(ex) && ex.length > 0;
      } catch {
        return false;
      }
    })();
    const activeSlot = activeTrayZeroIdx >= 0 && activeTrayZeroIdx <= 3 ? activeTrayZeroIdx + 1 : null;
    const fn = String(ps.filename || "").trim();
    const baseFn = fn ? fn.split("/").pop().split("\\").pop() : "";
    const isTerminalState = TERMINAL_PRINT_STATES.has(rawState);
    const isActivelyPrinting = !isTerminalState && (
      ACTIVE_PRINT_STATES.has(rawState) ||
      machStatus === "2" ||
      (Boolean(fn) && (progress > 0 || printDuration > 0 || currentLayer > 0))
    );
    const isReachedComplete = COMPLETED_PRINT_STATES.has(rawState) || progress >= 100;
    const isReachedStopped = STOPPED_PRINT_STATES.has(rawState) || hasException;
    const now = Date.now();

    let validFileCreateTime = "";
    if (fn) {
      const knownMeta = findCachedFileMeta(state, fn, baseFn, null);
      if (knownMeta?.createTime > 0) {
        validFileCreateTime = String(Math.floor(Number(knownMeta.createTime) / 1000));
      } else if (fileCreateTime && fileCreateTime !== "0") {
        if (!fnUpdateTime || !fctUpdateTime || Math.abs(fctUpdateTime - fnUpdateTime) <= 180000) {
          validFileCreateTime = fileCreateTime;
        }
      }
    } else if (isActivelyPrinting && fileCreateTime && fileCreateTime !== "0") {
      if (!fctUpdateTime || Math.abs(now - fctUpdateTime) <= 600000) {
        validFileCreateTime = fileCreateTime;
      }
    }

    activePrintInfo = {
      isActivelyPrinting,
      baseFilename: baseFn,
      fileCreateTime: validFileCreateTime,
      taskUuid,
      sessionId: 0
    };

    if (fn) {
      const canonKey = normalizeFileKey(baseFn);
      const prev = state.liveSnapshotsByFile[canonKey] || state.liveSnapshotsByFile[fn] || null;
      const snapParams = {
        isActivelyPrinting, isTerminalState, isReachedComplete, isReachedStopped,
        prog: progress, currentLayer, totalLayer, printDuration, totalDuration,
        remainingTimeSec, wasPaused, activeSlot, filename: baseFn,
        taskUuid, fileCreateTime: validFileCreateTime, fnUpdateTime,
        activeTrayZeroIdx, trayUpdateTime, prevObservedTray: state.lastObservedTrayState, now
      };
      recordSnapshotEntry(state.liveSnapshotsByFile, canonKey, prev, snapParams);
      activePrintInfo.sessionId = Number(state.liveSnapshotsByFile[canonKey]?.sessionId || 0);
      if (fn !== canonKey && state.liveSnapshotsByFile[fn]) {
        recordSnapshotEntry(state.liveSnapshotsByFile, fn, state.liveSnapshotsByFile[fn], snapParams);
      }
      if (isActivelyPrinting) changed = true;
    } else if (!isActivelyPrinting) {
      const activeSnaps = Object.entries(state.liveSnapshotsByFile || {}).filter(([, s]) => s && !s.finalized && Number(s.lastPrintingAt || 0) > 0);
      const maxLastPrintAt = Math.max(0, ...activeSnaps.map(([, s]) => Number(s.lastPrintingAt || 0)));
      for (const [k, snap] of activeSnaps) {
        const isMostRecentFresh = Number(snap.lastPrintingAt || 0) === maxLastPrintAt && (now - maxLastPrintAt) <= 600000;
        const hadIdle = Boolean(snap.firstIdleAt);
        recordSnapshotEntry(state.liveSnapshotsByFile, k, snap, {
          isActivelyPrinting: false,
          isTerminalState,
          isReachedComplete: isReachedComplete && isMostRecentFresh,
          isReachedStopped: isReachedStopped && isMostRecentFresh,
          prog: 0,
          currentLayer: 0,
          totalLayer: 0,
          printDuration: 0,
          totalDuration: 0,
          remainingTimeSec: -1,
          wasPaused: false,
          activeSlot,
          filename: snap.filename || "",
          fnUpdateTime,
          now
        });
        if (!hadIdle && state.liveSnapshotsByFile[k]?.firstIdleAt) changed = true;
      }
    } else if (validFileCreateTime) {
      const ckey = "ctime:" + validFileCreateTime;
      const prev = state.liveSnapshotsByFile[ckey] || null;
      const cachedMeta = findCachedFileMeta(state, "", "", { file_create_time: validFileCreateTime });
      recordSnapshotEntry(state.liveSnapshotsByFile, ckey, prev, {
        isActivelyPrinting,
        isTerminalState,
        isReachedComplete,
        isReachedStopped,
        prog: progress,
        currentLayer,
        totalLayer,
        printDuration,
        totalDuration,
        remainingTimeSec,
        wasPaused,
        activeSlot,
        filename: prev?.filename || cachedMeta?.filename || "",
        taskUuid,
        fileCreateTime: validFileCreateTime,
        fnUpdateTime,
        activeTrayZeroIdx,
        trayUpdateTime,
        prevObservedTray: state.lastObservedTrayState,
        now
      });
    }

    if (detectIdleManualLoadPurge(state, { activeTrayZeroIdx, trayUpdateTime, isActivelyPrinting, rawState, now, newlyDeductedBySpool })) {
      changed = true;
    }

    let trays = [];
    if (Array.isArray(ci.canvas_list)) {
      for (const unit of ci.canvas_list) {
        if (Array.isArray(unit.tray_list)) trays.push(...unit.tray_list);
      }
    } else if (Array.isArray(ci.tray_list)) {
      trays = ci.tray_list;
    }

    if (trays.length > 0) {
      const isZeroIndexed = trays.some(t => Number(t.tray_id ?? t.trayId) === 0);
      trays.forEach((tray, idx) => {
        const rawId = tray.tray_id ?? tray.trayId;
        const slotNum = rawId !== undefined
          ? (isZeroIndexed ? Number(rawId) + 1 : Number(rawId))
          : (idx + 1);
        if (slotNum < 1 || slotNum > 4) return;

        const currentInSlot = state.spools.find(s => Number(s.slot) === slotNum);
        const trayStatus = tray.status !== undefined ? Number(tray.status) : 1;
        const rawColorStr = String(tray.filament_color || tray.color || "").trim();

        if (trayStatus === 0 && !rawColorStr) {
          if (currentInSlot) {
            currentInSlot.slot = 0;
            currentInSlot.unmountedAt = Date.now();
            changed = true;
          }
          return;
        }
        if (!rawColorStr) return;

        const cloudColor = normalizeColorHex(rawColorStr);
        const cloudMaterial = String(tray.filament_type || tray.material || "PLA").trim();

        if (currentInSlot) {
          const prevCloudColor = normalizeColorHex(currentInSlot.cloudColor || currentInSlot.color);
          const isPlaceholder = prevCloudColor === "#3A7BD5";
          const sameColor = !isPlaceholder && areColorsEquivalentOnCanvas(prevCloudColor, cloudColor);
          if (sameColor) {
            if (currentInSlot.cloudColor !== cloudColor) {
              currentInSlot.cloudColor = cloudColor;
              if (!currentInSlot.userEdited) {
                currentInSlot.color = cloudColor;
              }
              changed = true;
            }
            if ((isPlaceholder || !currentInSlot.userEdited) && cloudMaterial) {
              if (currentInSlot.material !== cloudMaterial) {
                currentInSlot.material = cloudMaterial;
                changed = true;
              }
              const autoName = `${cloudMaterial} ${guessColorNameItalian(cloudColor)}`;
              if (currentInSlot.name !== autoName) {
                currentInSlot.name = autoName;
                changed = true;
              }
            }
          } else {
            currentInSlot.slot = 0;
            currentInSlot.unmountedAt = Date.now();
            const getBaseMaterialFamily = (mat) => {
              const m = String(mat || "").trim().toUpperCase();
              if (m.startsWith("PLA")) return "PLA";
              if (m.startsWith("PETG")) return "PETG";
              if (m.startsWith("ABS")) return "ABS";
              if (m.startsWith("ASA")) return "ASA";
              if (m.startsWith("TPU")) return "TPU";
              if (m.startsWith("PA") || m.includes("NYLON")) return "PA";
              return m;
            };
            const matchingArchived = state.spools.find(
              s => (!s.slot || Number(s.slot) === 0) &&
                s.id !== currentInSlot.id &&
                areColorsEquivalentOnCanvas(s.color, cloudColor) &&
                getBaseMaterialFamily(s.material) === getBaseMaterialFamily(cloudMaterial)
            );
            if (matchingArchived) {
              matchingArchived.slot = slotNum;
              matchingArchived.color = cloudColor;
              matchingArchived.cloudColor = cloudColor;
            } else {
              state.spools.push({
                id: "spool-slot-" + slotNum + "-" + Date.now(),
                name: `${cloudMaterial} ${guessColorNameItalian(cloudColor)}`,
                material: cloudMaterial,
                color: cloudColor,
                cloudColor: cloudColor,
                initialWeight: 1000,
                remainingWeight: 1000,
                slot: slotNum,
                createdAt: Date.now()
              });
            }
            changed = true;
          }
        } else {
          const getBaseMaterialFamily = (mat) => {
            const m = String(mat || "").trim().toUpperCase();
            if (m.startsWith("PLA")) return "PLA";
            if (m.startsWith("PETG")) return "PETG";
            if (m.startsWith("ABS")) return "ABS";
            if (m.startsWith("ASA")) return "ASA";
            if (m.startsWith("TPU")) return "TPU";
            if (m.startsWith("PA") || m.includes("NYLON")) return "PA";
            return m;
          };
          const matchingArchived = state.spools.find(
            s => (!s.slot || Number(s.slot) === 0) &&
              areColorsEquivalentOnCanvas(s.color, cloudColor) &&
              getBaseMaterialFamily(s.material) === getBaseMaterialFamily(cloudMaterial)
          );
          if (matchingArchived) {
            matchingArchived.slot = slotNum;
            matchingArchived.color = cloudColor;
            matchingArchived.cloudColor = cloudColor;
          } else {
            state.spools.push({
              id: "spool-slot-" + slotNum + "-" + Date.now(),
              name: `${cloudMaterial} ${guessColorNameItalian(cloudColor)}`,
              material: cloudMaterial,
              color: cloudColor,
              cloudColor: cloudColor,
              initialWeight: 1000,
              remainingWeight: 1000,
              slot: slotNum,
              createdAt: Date.now()
            });
          }
          changed = true;
        }
      });
    }
  }

  // 2. Cache Local Files on Printer
  try {
    const filesResp = await matrixFetch(
      region,
      token,
      `/api/v1/device-management-server/local-file/page?serialNo=${encodeURIComponent(sn)}&pageNo=1&pageSize=100`,
      "GET"
    );
    const fileList = filesResp?.data?.list || filesResp?.data?.records || (Array.isArray(filesResp?.data) ? filesResp.data : []);
    for (const f of fileList) {
      if (!f || !f.filename) continue;
      const baseOnly = f.filename.split("/").pop().split("\\").pop();
      const key = normalizeFileKey(baseOnly);
      const prevEntry = state.fileMetaCache[key] || state.fileMetaCache[f.filename] || null;
      if (!prevEntry) changed = true;
      const entry = {
        filename: baseOnly,
        fullFilename: f.filename,
        totalFilamentUsed: Number(f.totalFilamentUsed ?? f.filamentUsed ?? 0),
        totalFilamentUsedLength: Number(f.totalFilamentUsedLength ?? 0),
        printTime: Number(f.printTime || 0),
        layer: Number(f.layer || 0),
        createTime: Number(f.createTime || 0),
        colorMap: f.colorMap || null,
        cachedAt: Date.now(),
        ...(Array.isArray(prevEntry?.filamentBreakdown) && prevEntry.filamentBreakdown.length > 0
          ? { filamentBreakdown: prevEntry.filamentBreakdown }
          : {}),
        ...(prevEntry?.slicerUploadedAtMs ? { slicerUploadedAtMs: prevEntry.slicerUploadedAtMs } : {})
      };
      state.fileMetaCache[f.filename] = entry;
      state.fileMetaCache[normalizeFileKey(f.filename)] = entry;
      state.fileMetaCache[key] = entry;
      if (entry.createTime > 0) {
        state.fileMetaCache["ctime:" + entry.createTime] = entry;
        state.fileMetaCache["ctime:" + Math.floor(entry.createTime / 1000)] = entry;
      }
    }
  } catch {}

  // 3. Process Print History Tasks
  const historyResp = await matrixFetch(
    region,
    token,
    `/api/v1/device-management-server/device/event-data/page?deviceCode=${encodeURIComponent(sn)}&pageNo=1&pageSize=50&eventKey=history_task&sort=create_time,desc`,
    "GET"
  );

  const historyItems = historyResp?.data?.list || historyResp?.data?.records || [];
  const orderedItems = [...historyItems].reverse();

  for (const item of orderedItems) {
    const cloudId = String(item.id || "");
    if (!cloudId) continue;
    if (DEFAULT_IGNORED_OLD_TASK_IDS.includes(cloudId)) continue;
    if (state.manuallyDeletedTaskIds.includes(cloudId)) continue;
    if (state.ignoredCloudTaskIds.includes(cloudId)) continue;
    if (state.prints.some(p => p.cloudTaskId === cloudId)) continue;

    let ev = null;
    try {
      ev = typeof item.eventValue === "string" ? JSON.parse(item.eventValue) : item.eventValue;
    } catch {
      continue;
    }
    if (!ev || !ev.task_name) continue;

    const filename = ev.task_name;
    const baseFilename = filename.split("/").pop().split("\\").pop();
    const taskStatus = Number(ev.task_status || 1);
    const beginTimeSec = Number(ev.begin_time || 0);
    const endTimeSec = Number(ev.end_time || 0);
    const durationSec = endTimeSec > beginTimeSec ? (endTimeSec - beginTimeSec) : 0;

    const snapshot = getLiveSnapshotForTask(state, filename, baseFilename, ev);

    let fileMeta = findCachedFileMeta(state, filename, baseFilename, ev);

    if (!fileMeta) {
      const tryNames = filename === baseFilename ? [filename] : [filename, baseFilename];
      for (const qName of tryNames) {
        try {
          const singleFileResp = await matrixFetch(
            region,
            token,
            `/api/v1/device-management-server/local-file/filename?serialNo=${encodeURIComponent(sn)}&filename=${encodeURIComponent(qName)}`,
            "GET"
          );
          if (singleFileResp?.data?.filename) {
            const f = singleFileResp.data;
            fileMeta = {
              filename: baseFilename,
              fullFilename: f.filename,
              totalFilamentUsed: Number(f.totalFilamentUsed ?? f.filamentUsed ?? 0),
              totalFilamentUsedLength: Number(f.totalFilamentUsedLength ?? 0),
              printTime: Number(f.printTime || 0),
              layer: Number(f.layer || 0),
              createTime: Number(f.createTime || 0),
              colorMap: f.colorMap || null,
              cachedAt: Date.now()
            };
            state.fileMetaCache[f.filename] = fileMeta;
            state.fileMetaCache[normalizeFileKey(baseFilename)] = fileMeta;
            if (fileMeta.createTime > 0) {
              state.fileMetaCache["ctime:" + fileMeta.createTime] = fileMeta;
              state.fileMetaCache["ctime:" + Math.floor(fileMeta.createTime / 1000)] = fileMeta;
            }
            changed = true;
            break;
          }
        } catch {}
      }
    }

    const estimatedPrintTimeSec = Number(fileMeta?.printTime || parseSlicerTimeSecFromFilename(baseFilename) || 0);
    const preheatCutoffSec = estimatedPrintTimeSec > 0
      ? Math.min(240, Math.max(90, Math.round(estimatedPrintTimeSec * 0.25)))
      : 240;

    // Ignore prints cancelled immediately or during pre-heating / bed-leveling / purge before extrusion started
    if (taskStatus !== 1) {
      const cancelledPreExtrusion =
        (snapshot && !snapshot.reachedComplete && Number(snapshot.currentLayer || 0) < 2 && Number(snapshot.progress || 0) < 2) ||
        (!snapshot && durationSec <= preheatCutoffSec);
      if (cancelledPreExtrusion) {
        if (finalizeMatchingSnapshotsForTask(state, filename, baseFilename, ev)) {
          changed = true;
        }
        continue;
      }
    }

    let isEstimatedFromTime = false;
    let totalFilamentUsedGrams = Number(fileMeta?.totalFilamentUsed ?? ev?.totalFilamentUsed ?? 0);
    if (totalFilamentUsedGrams <= 0) {
      const lenMm = Number(fileMeta?.totalFilamentUsedLength ?? ev?.totalFilamentUsedLength ?? 0);
      if (lenMm > 0) totalFilamentUsedGrams = round2((lenMm / 1000) * 2.98);
    }

    // Fallback for prints sent via LAN from ElegooSlicer that do not appear in Cloud local-file/page
    if (totalFilamentUsedGrams <= 0) {
      const slicerSec = parseSlicerTimeSecFromFilename(baseFilename);
      const snapDurSec = Number(snapshot?.printDuration || 0);
      const netExtrusionSec = durationSec > 300 ? Math.max(60, durationSec - 240) : durationSec;
      const estSec = slicerSec || snapDurSec || netExtrusionSec;
      if (estSec > 0) {
        const layerHeight = parseLayerHeightFromFilename(baseFilename);
        const layerScale = Math.max(0.3, Math.min(1.5, layerHeight / 0.2));
        totalFilamentUsedGrams = Math.max(0.5, round2(estSec * 0.012667 * layerScale));
        isEstimatedFromTime = true;
      }
    }

    if (totalFilamentUsedGrams <= 0) {
      continue;
    }

    const slotUsed = resolveSlotForPrint(state, fileMeta, filename, ev);

    let progressPct = 100;

    if (taskStatus !== 1) {
      if (snapshot && snapshot.progress > 0 && snapshot.progress < 100) {
        progressPct = Math.round(snapshot.progress);
      } else if (snapshot && snapshot.totalLayer > 0 && snapshot.currentLayer > 0) {
        progressPct = Math.max(1, Math.min(99, Math.round((snapshot.currentLayer / snapshot.totalLayer) * 100)));
      } else if (estimatedPrintTimeSec > 0 && durationSec > preheatCutoffSec) {
        const netExtrusionSec = durationSec - preheatCutoffSec;
        progressPct = Math.max(1, Math.min(99, Math.round((netExtrusionSec / estimatedPrintTimeSec) * 100)));
      } else if (durationSec > preheatCutoffSec) {
        progressPct = 50;
      } else {
        if (finalizeMatchingSnapshotsForTask(state, filename, baseFilename, ev)) {
          changed = true;
        }
        continue;
      }
    }

    if (finalizeMatchingSnapshotsForTask(state, filename, baseFilename, ev)) {
      changed = true;
    }

    const stoppedLayer = taskStatus !== 1 && snapshot && Number(snapshot.currentLayer || 0) > 0 ? Math.round(Number(snapshot.currentLayer)) : 0;
    const knownTotalLayers = Math.round(Number(snapshot?.totalLayer || fileMeta?.layer || 0));
    const timingHint = snapshot ? {
      printDuration: Number(snapshot.printDuration || 0),
      layerEnteredAtLayer: Number(snapshot.layerEnteredAtLayer || 0),
      layerEnteredAtDurSec: Number(snapshot.layerEnteredAtDurSec || 0),
      prevLayerLastDurSec: Number(snapshot.prevLayerLastDurSec || 0),
      layerObservedCount: Number(snapshot.layerObservedCount || 0),
      progress: Number(snapshot.progress || 0),
      lastPrintingAt: Number(snapshot.lastPrintingAt || 0),
      endTimeMs: endTimeSec > 0 ? endTimeSec * 1000 : 0,
      wasPaused: Boolean(snapshot.wasPaused)
    } : null;
    const layerMatch = taskStatus !== 1 && stoppedLayer > 0
      ? lookupExactLayerGrams(state, baseFilename, stoppedLayer, knownTotalLayers, totalFilamentUsedGrams, fileMeta, timingHint)
      : null;
    const actualGrams = layerMatch ? layerMatch.exactGrams : round2((totalFilamentUsedGrams * progressPct) / 100);
    const usageRes = layerMatch?.spoolUsages
      ? { spoolId: layerMatch.spoolUsages[0].spoolId, spoolUsages: layerMatch.spoolUsages, exactSlicerBreakdown: true, exactTotalGrams: layerMatch.exactGrams }
      : buildSpoolUsagesForPrint(state, actualGrams, snapshot, fileMeta, filename, ev, progressPct);
    if (layerMatch && !layerMatch.spoolUsages && usageRes) {
      if (Array.isArray(usageRes.spoolUsages) && usageRes.spoolUsages.length > 1) {
        const uSum = usageRes.spoolUsages.reduce((a, u) => a + Number(u.grams || 0), 0);
        if (uSum > 0) {
          usageRes.spoolUsages = usageRes.spoolUsages.map(u => ({
            spoolId: u.spoolId,
            grams: round2((Number(u.grams || 0) * layerMatch.exactGrams) / uSum)
          }));
          const diff = round2(layerMatch.exactGrams - usageRes.spoolUsages.reduce((a, u) => a + u.grams, 0));
          if (diff !== 0 && usageRes.spoolUsages[0]) {
            usageRes.spoolUsages[0].grams = Math.max(0, round2(usageRes.spoolUsages[0].grams + diff));
          }
          usageRes.exactTotalGrams = layerMatch.exactGrams;
        }
      }
      usageRes.exactSlicerBreakdown = false;
    }
    const finalActualGrams = layerMatch
      ? layerMatch.exactGrams
      : (usageRes.exactSlicerBreakdown && usageRes.exactTotalGrams > 0
          ? usageRes.exactTotalGrams
          : actualGrams);
    const spoolId = usageRes.spoolId;

    const printTimestamp = endTimeSec > 0 ? endTimeSec * 1000 : Date.now();
    const fileKey = normalizeFileKey(baseFilename);
    const taskUuid = String(ev.task_id || "").trim();
    const existingSnapPrint = state.prints.find(p => {
      if (!p || p.entryType === "purge" || !isSyntheticTaskId(p.cloudTaskId)) return false;
      if (taskUuid && p.taskUuid && p.taskUuid === taskUuid) return true;
      if (taskUuid && p.taskUuid && p.taskUuid !== taskUuid) return false;
      if (String(p.cloudTaskId || "").startsWith("file:") && ev.file_create_time && String(p.cloudTaskId).endsWith(":" + ev.file_create_time)) {
        return true;
      }
      if (normalizeFileKey(p.filename) !== fileKey) return false;
      const pTs = Number(p.timestamp || 0);
      if (beginTimeSec > 0 && pTs < (beginTimeSec * 1000) - 60000) return false;
      return Math.abs(pTs - printTimestamp) <= 4 * 3600 * 1000;
    });

    if (existingSnapPrint) {
      existingSnapPrint.snapshotTaskId = existingSnapPrint.snapshotTaskId || existingSnapPrint.cloudTaskId;
      existingSnapPrint.cloudTaskId = cloudId;
      if (taskUuid) existingSnapPrint.taskUuid = taskUuid;
      existingSnapPrint.timestamp = printTimestamp;
      if (!existingSnapPrint.userEditedPrint) {
        const prevActual = Number(existingSnapPrint.actualGrams || 0);
        const oldUsages = existingSnapPrint.gramsDeducted ? getPrintSpoolUsages(existingSnapPrint) : [];
        const existingPurgeGrams = round2(Number(existingSnapPrint.startPurgeGrams || 0));
        const existingPurgeSpoolId = String(existingSnapPrint.startPurgeSpoolId || existingSnapPrint.spoolId || spoolId || "");
        existingSnapPrint.status = taskStatus;
        existingSnapPrint.progressPct = progressPct;
        existingSnapPrint.totalEstimatedGrams = round2(totalFilamentUsedGrams);
        existingSnapPrint.estimatedFromTime = isEstimatedFromTime;
        existingSnapPrint.gramsDeducted = true;
        if (layerMatch) {
          if (stoppedLayer > 0) existingSnapPrint.stoppedLayer = stoppedLayer;
          existingSnapPrint.exactLayerGcode = true;
          if (typeof layerMatch.layerFrac === "number") existingSnapPrint.stoppedLayerFrac = layerMatch.layerFrac;
        }
        if (usageRes.exactSlicerBreakdown && !existingSnapPrint.spoolManuallyEdited) {
          existingSnapPrint.exactSlicerBreakdown = true;
        }
        let newUsages;
        if (existingSnapPrint.spoolManuallyEdited) {
          const targetTotal = Math.max(0.1, round2(finalActualGrams + existingPurgeGrams));
          if (Array.isArray(existingSnapPrint.spoolUsages) && existingSnapPrint.spoolUsages.length > 0 && prevActual > 0) {
            newUsages = existingSnapPrint.spoolUsages.map(u => ({
              spoolId: u.spoolId,
              grams: round2((Number(u.grams || 0) * targetTotal) / prevActual)
            }));
            const sumS = round2(newUsages.reduce((a, x) => a + x.grams, 0));
            const diffS = round2(targetTotal - sumS);
            if (diffS !== 0 && newUsages[0]) newUsages[0].grams = Math.max(0, round2(newUsages[0].grams + diffS));
            existingSnapPrint.spoolUsages = newUsages.filter(u => u.grams > 0);
          } else {
            const spId = existingSnapPrint.spoolId || spoolId;
            newUsages = spId && targetTotal > 0 ? [{ spoolId: spId, grams: targetTotal }] : [];
          }
          existingSnapPrint.actualGrams = targetTotal;
        } else {
          const applied = applyStartPurgeToUsageResult(
            usageRes,
            finalActualGrams,
            existingPurgeGrams !== 0 ? { grams: existingPurgeGrams, spoolId: existingPurgeSpoolId } : null
          );
          existingSnapPrint.actualGrams = applied.finalActualGrams;
          if (applied.spoolId) existingSnapPrint.spoolId = applied.spoolId;
          if (applied.spoolUsages) {
            existingSnapPrint.spoolUsages = applied.spoolUsages;
            newUsages = applied.spoolUsages;
          } else {
            delete existingSnapPrint.spoolUsages;
            const spId = existingSnapPrint.spoolId || spoolId;
            newUsages = spId && applied.finalActualGrams > 0 ? [{ spoolId: spId, grams: applied.finalActualGrams }] : [];
          }
          const lastSlot = resolveLastSlotFromUsage(state, applied, snapshot);
          if (lastSlot) existingSnapPrint.lastSlot = lastSlot;
        }
        adjustSpoolsForPrintUsages(state.spools, oldUsages, +1, { newlyDeductedBySpool });
        adjustSpoolsForPrintUsages(state.spools, newUsages, -1, { newlyDeductedBySpool });
      }
      changed = true;
    } else {
      const purgeInfo = resolveStartPurgeForNewPrint(state, usageRes, snapshot, fileMeta, printTimestamp);
      const applied = applyStartPurgeToUsageResult(usageRes, finalActualGrams, purgeInfo);
      const lastSlot = resolveLastSlotFromUsage(state, applied, snapshot);
      const usagesToDeduct = applied.spoolUsages || (applied.spoolId && applied.finalActualGrams > 0 ? [{ spoolId: applied.spoolId, grams: applied.finalActualGrams }] : []);
      if (usagesToDeduct.length > 0) {
        adjustSpoolsForPrintUsages(state.spools, usagesToDeduct, -1, { newlyDeductedBySpool });
      }

      state.prints.unshift({
        id: "print-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6),
        cloudTaskId: cloudId,
        taskUuid: taskUuid || undefined,
        filename: baseFilename,
        status: taskStatus,
        spoolId: applied.spoolId,
        ...(lastSlot ? { lastSlot } : {}),
        ...(applied.spoolUsages ? { spoolUsages: applied.spoolUsages } : {}),
        ...(usageRes.exactSlicerBreakdown ? { exactSlicerBreakdown: true } : {}),
        ...(stoppedLayer > 0 ? { stoppedLayer } : {}),
        ...(knownTotalLayers > 0 ? { totalLayers: knownTotalLayers } : {}),
        ...(layerMatch ? { exactLayerGcode: true } : {}),
        ...(layerMatch && typeof layerMatch.layerFrac === "number" ? { stoppedLayerFrac: layerMatch.layerFrac } : {}),
        ...(applied.startPurgeGrams !== 0 ? { startPurgeGrams: applied.startPurgeGrams, startPurgeSpoolId: applied.startPurgeSpoolId } : {}),
        totalEstimatedGrams: round2(totalFilamentUsedGrams),
        progressPct,
        actualGrams: applied.finalActualGrams,
        gramsDeducted: true,
        estimatedFromTime: isEstimatedFromTime,
        timestamp: printTimestamp
      });
      changed = true;
    }
  }

  const snapRecovery = await recoverMissingPrintsFromSnapshots(state, {
    sn,
    region,
    token,
    activePrintInfo,
    newlyDeductedBySpool
  });
  if (snapRecovery.recoveredCount > 0 || snapRecovery.snapshotsUpdated) {
    changed = true;
  }

  const fileRecovery = recoverMissedPrintsFromFileCache(state, {
    activePrintInfo,
    newlyDeductedBySpool
  });
  if (fileRecovery.recoveredCount > 0 || fileRecovery.baselineUpdated) {
    changed = true;
  }

  if (changed) {
    state.prints.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    state.isBackgroundSync = true;
    state.baseUpdatedAt = baseUpdatedAt;
    state.newlyDeductedBySpool = newlyDeductedBySpool;
    await saveDbStateForAccount(env, accountKey, state);
  }

  return { synced: true, changed };
}

const ALLOWED_READONLY_ENDPOINTS = [
  "/api/v1/device-management-server/device/list",
  "/api/v1/device-management-server/device/report-data/list",
  "/api/v1/device-management-server/local-file/page",
  "/api/v1/device-management-server/local-file/filename",
  "/api/v1/device-management-server/device/event-data/page",
  "/api/v1/account-center-server/account-info/account"
];

function isEndpointAllowed(endpoint) {
  const clean = String(endpoint || "").split("?")[0].trim();
  return ALLOWED_READONLY_ENDPOINTS.includes(clean);
}

function withSecurityHeaders(response) {
  const newHeaders = new Headers(response.headers);
  newHeaders.set("X-Frame-Options", "DENY");
  newHeaders.set("X-Content-Type-Options", "nosniff");
  newHeaders.set("Referrer-Policy", "no-referrer");
  newHeaders.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  newHeaders.set("Access-Control-Allow-Origin", "*");
  newHeaders.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  newHeaders.set("Access-Control-Allow-Headers", "Content-Type, X-Account-Key, X-Elegoo-Token");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: newHeaders
  });
}

function sanitizeStateForClient(state) {
  if (!state || typeof state !== "object") return state;
  const clone = structuredClone(state);
  if (clone.auth && typeof clone.auth === "object") {
    delete clone.auth.passwordHash;
    delete clone.auth.passwordSalt;
  }
  return clone;
}

async function verifyTokenBelongsToAccount(region, reqToken, existingState) {
  if (!reqToken) return { authorized: false, isNewLiveToken: false, user: null };
  if (!existingState || !existingState.auth) return { authorized: true, isNewLiveToken: false, user: null };
  if (existingState.auth.token === reqToken) {
    return { authorized: true, isNewLiveToken: false, user: existingState.auth.user || null };
  }
  if (Array.isArray(existingState.validTokens) && existingState.validTokens.includes(reqToken)) {
    return { authorized: true, isNewLiveToken: false, user: existingState.auth.user || null };
  }

  // Verify fresh token directly against Elegoo Cloud Account Center
  try {
    const prof = await matrixFetch(region || existingState.auth.region || "intl", reqToken, "/api/v1/account-center-server/account-info/account", "GET");
    if (prof && (prof.code === 0 || prof.code === 200) && prof.data && prof.data.id) {
      const profEmail = String(prof.data.email || "").trim().toLowerCase();
      const profId = String(prof.data.id || "").trim().toLowerCase();
      const storedEmail = String(existingState.auth.email || existingState.auth.user?.email || "").trim().toLowerCase();
      const storedId = String(existingState.auth.user?.id || "").trim().toLowerCase();
      if ((profEmail && profEmail === storedEmail) || (profId && profId === storedId)) {
        return { authorized: true, isNewLiveToken: true, user: prof.data };
      }
    }
  } catch {}
  return { authorized: false, isNewLiveToken: false, user: null };
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return withSecurityHeaders(new Response(null, { status: 204 }));
    }

    const url = new URL(request.url);

    // 1. GET /api/info
    if (url.pathname === "/api/info" && request.method === "GET") {
      return withSecurityHeaders(Response.json({
        port: 443,
        lanIps: [url.host]
      }));
    }

    // 2. GET / POST /api/data (isolated per Elegoo user account & cryptographically verified)
    if (url.pathname === "/api/data") {
      const accountParam =
        url.searchParams.get("account") ||
        request.headers.get("X-Account-Key") ||
        "";
      const reqToken = String(request.headers.get("X-Elegoo-Token") || "").trim();

      if (request.method === "GET") {
        if (!reqToken) {
          return withSecurityHeaders(Response.json({ empty: true }, { status: 401 }));
        }
        const state = await getDbStateForAccount(env, accountParam || reqToken);
        if (!state) return withSecurityHeaders(Response.json({ empty: true }));

        const authCheck = await verifyTokenBelongsToAccount(state.auth?.region || "intl", reqToken, state);
        if (!authCheck.authorized) {
          return withSecurityHeaders(Response.json({ empty: true }, { status: 403 }));
        }

        const slotsFixed = ensureFourCanvasSlotsExist(state);
        const reconciled = reconcileExistingPrintsAndSpools(state);

        // Only update state.auth.token if reqToken is a brand-new live token verified on Elegoo Cloud;
        // never overwrite a newer active token with an older one from validTokens.
        const shouldAdoptNewToken = authCheck.isNewLiveToken && state.auth && state.auth.token !== reqToken;
        if (shouldAdoptNewToken || slotsFixed || reconciled) {
          if (shouldAdoptNewToken) {
            state.auth.token = reqToken;
            if (authCheck.user) state.auth.user = authCheck.user;
            state.validTokens = Array.from(new Set([...(state.validTokens || []), reqToken])).slice(-25);
          }
          await saveDbStateForAccount(env, accountParam || reqToken, state);
        }

        return withSecurityHeaders(Response.json(sanitizeStateForClient(state)));
      }

      if (request.method === "POST") {
        const body = await request.json();
        const tokenToSave = String(reqToken || body?.auth?.token || "").trim();
        if (!tokenToSave) {
          return withSecurityHeaders(Response.json({ ok: false, error: "Unauthorized" }, { status: 401 }));
        }
        const key = resolveCanonicalAccountKey(accountParam || body?.accountKey, body) || tokenToSave;
        let existing = await getDbStateForAccount(env, key);
        if (!existing && accountParam && normalizeAccountKey(accountParam) !== key) {
          existing = await getDbStateForAccount(env, accountParam);
        }

        if (existing) {
          const authCheck = await verifyTokenBelongsToAccount(body?.auth?.region || existing.auth?.region || "intl", tokenToSave, existing);
          if (!authCheck.authorized) {
            return withSecurityHeaders(Response.json({ ok: false, error: "Forbidden" }, { status: 403 }));
          }
          // Prevent a client with an older cached token from downgrading the active token stored on Cloudflare
          if (!authCheck.isNewLiveToken && existing.auth?.token && existing.auth.token !== tokenToSave) {
            body.auth = body.auth || {};
            body.auth.token = existing.auth.token;
          }
          body.validTokens = Array.from(new Set([...(existing.validTokens || []), tokenToSave, body.auth?.token].filter(Boolean))).slice(-25);
        } else {
          body.validTokens = [tokenToSave];
        }

        const saveRes = await saveDbStateForAccount(env, key, body);
        return withSecurityHeaders(Response.json({
          ok: true,
          activeToken: body.auth?.token || tokenToSave,
          updatedAt: saveRes?.updatedAt || body.updatedAt
        }));
      }
    }

    // 2b. POST /api/layer-profile (uploaded by Elegoo Slicer post-process hook)
    if (url.pathname === "/api/layer-profile" && request.method === "POST") {
      try {
        const accountParam =
          url.searchParams.get("account") ||
          request.headers.get("X-Account-Key") ||
          "";
        const reqToken = String(request.headers.get("X-Elegoo-Token") || "").trim();
        if (!reqToken || !accountParam) {
          return withSecurityHeaders(Response.json({ ok: false, error: "Unauthorized" }, { status: 401 }));
        }
        const state = await getDbStateForAccount(env, accountParam);
        if (!state) {
          return withSecurityHeaders(Response.json({ ok: false, error: "Account not found" }, { status: 404 }));
        }
        const authCheck = await verifyTokenBelongsToAccount(state.auth?.region || "intl", reqToken, state);
        if (!authCheck.authorized) {
          return withSecurityHeaders(Response.json({ ok: false, error: "Forbidden" }, { status: 403 }));
        }
        const rawProfile = await request.json();
        const profile = normalizeLayerProfile(rawProfile);
        if (!profile) {
          return withSecurityHeaders(Response.json({ ok: false, error: "Invalid layer profile" }, { status: 400 }));
        }
        state.layerProfiles = mergeLayerProfiles([profile], state.layerProfiles);
        await saveDbStateForAccount(env, accountParam, state);
        return withSecurityHeaders(Response.json({ ok: true, count: state.layerProfiles.length, fileKey: profile.fileKey }));
      } catch (err) {
        return withSecurityHeaders(Response.json({ ok: false, error: err?.message || "Bad request" }, { status: 400 }));
      }
    }

    // 3. POST /api/cloud/login (Smart Login reusing active session + Official Elegoo RSA + AES-256-CBC + Token Login)
    if (url.pathname === "/api/cloud/login" && request.method === "POST") {
      try {
        const reqData = await request.json();
        const email = String(reqData.email || "").trim();
        const password = String(reqData.password || "").trim();
        const manualToken = String(reqData.token || (/^[a-f0-9]{32}$/i.test(password) ? password : "")).trim();
        const region = reqData.region || "intl";
        const baseUrl = getMatrixBaseUrl(region);
        const reqHost = url.hostname;
        const isLocalReq = reqHost === "localhost" || reqHost === "127.0.0.1";

        if (!manualToken && !isLocalReq) {
          return withSecurityHeaders(Response.json({
            ok: false,
            error: "Accesso tramite email/password disabilitato sulla Web App. Scansiona il Codice QR dall'app PC."
          }, { status: 403 }));
        }

        // Allow pasting / syncing a 32-char Elegoo Cloud token directly (e.g. from Elegoo Slicer Bridge)
        if (/^[a-f0-9]{32}$/i.test(manualToken)) {
          const manualRefreshToken = String(reqData.refreshToken || "").trim();
          const prof = await matrixFetch(region, manualToken, "/api/v1/account-center-server/account-info/account", "GET");
          if (prof && (prof.code === 0 || prof.code === 200) && prof.data && prof.data.id) {
            const accKey = prof.data.email || email || prof.data.id;
            const existing = await getDbStateForAccount(env, accKey);
            let savedRefresh = manualRefreshToken;
            if (existing) {
              existing.auth = existing.auth || {};
              existing.auth.token = manualToken;
              if (manualRefreshToken) {
                existing.auth.refreshToken = manualRefreshToken;
              }
              savedRefresh = existing.auth.refreshToken || "";
              existing.auth.region = region;
              existing.auth.email = prof.data.email || existing.auth.email || email;
              existing.auth.user = prof.data;
              existing.auth.loggedIn = true;
              existing.validTokens = Array.from(new Set([...(existing.validTokens || []), manualToken])).slice(-25);
              await saveDbStateForAccount(env, accKey, existing);
            } else {
              await saveDbStateForAccount(env, accKey, {
                accountKey: normalizeAccountKey(accKey),
                auth: {
                  loggedIn: true,
                  region,
                  email: prof.data.email || email,
                  token: manualToken,
                  refreshToken: manualRefreshToken,
                  user: prof.data
                },
                spools: [],
                prints: [],
                fileMetaCache: {},
                liveSnapshotsByFile: {},
                ignoredCloudTaskIds: [...DEFAULT_IGNORED_OLD_TASK_IDS],
                manuallyDeletedTaskIds: [],
                validTokens: [manualToken],
                subscription: { tier: "free", active: true }
              });
            }
            return withSecurityHeaders(Response.json({
              ok: true,
              region,
              token: manualToken,
              refreshToken: savedRefresh,
              user: prof.data,
              reusedSession: true
            }));
          }
        }

        // Smart Login: check if we already hold a valid active Elegoo token AND password matches stored PBKDF2 hash.
        // Reusing the active token avoids generating a new token that would disconnect Elegoo Slicer on PC.
        if (email && password) {
          const existing = await getDbStateForAccount(env, email);
          if (existing?.auth?.token && existing?.auth?.passwordHash && existing?.auth?.passwordSalt) {
            const passOk = await verifyPasswordPBKDF2(password, existing.auth.passwordSalt, existing.auth.passwordHash);
            if (passOk) {
              try {
                const prof = await matrixFetch(region, existing.auth.token, "/api/v1/account-center-server/account-info/account", "GET");
                if (prof && (prof.code === 0 || prof.code === 200) && prof.data && prof.data.id) {
                  existing.auth.user = prof.data;
                  existing.auth.region = region;
                  existing.auth.loggedIn = true;
                  await saveDbStateForAccount(env, email, existing);
                  return withSecurityHeaders(Response.json({
                    ok: true,
                    region,
                    token: existing.auth.token,
                    refreshToken: existing.auth.refreshToken || "",
                    user: prof.data,
                    reusedSession: true
                  }));
                }
              } catch {}
            }
          }
        }

        // Official Elegoo Account Center RSA + AES-256-CBC handshake (used only if no live session exists)
        try {
          const keyResp = await fetch(`${baseUrl}/api/v1/account-center-server/account-auth/key`, {
            method: "POST",
            headers: getMatrixHeaders(""),
            body: JSON.stringify({ clientId: "Slicer" })
          });
          const keyData = await keyResp.json();
          const pubKey = keyData?.data?.publicKey || keyData?.publicKey || "";

          if (pubKey) {
            const aesKeyPlain = randomString("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", 32);
            const aesIvPlain = randomString("0123456789", 16);

            const encPassword = await aesEncryptBase64(password, aesKeyPlain, aesIvPlain);
            const encAesKey = rsaEncryptSpkiBase64(aesKeyPlain, pubKey);
            const encAesIv = rsaEncryptSpkiBase64(aesIvPlain, pubKey);

            const loginResp = await fetch(`${baseUrl}/api/v1/account-center-server/account-auth/login/email/password`, {
              method: "POST",
              headers: getMatrixHeaders(""),
              body: JSON.stringify({
                clientId: "Slicer",
                email,
                password: encPassword,
                aesKey: encAesKey,
                aesIv: encAesIv
              })
            });
            const loginObj = await loginResp.json();
            const token = loginObj?.data?.token || loginObj?.data?.accessToken || "";
            if (token) {
              let userObj = { email };
              try {
                const prof = await matrixFetch(region, token, "/api/v1/account-center-server/account-info/account", "GET");
                if (prof && prof.data && prof.data.id) userObj = prof.data;
              } catch {}

              const { saltHex, hashHex } = await hashPasswordPBKDF2(password);
              const accKey = userObj.email || email || userObj.id;
              const existing = await getDbStateForAccount(env, accKey);
              if (existing) {
                existing.auth = existing.auth || {};
                existing.auth.token = token;
                if (loginObj?.data?.refreshToken) existing.auth.refreshToken = loginObj.data.refreshToken;
                existing.auth.region = region;
                existing.auth.email = userObj.email || email;
                existing.auth.user = userObj;
                existing.auth.loggedIn = true;
                existing.auth.passwordSalt = saltHex;
                existing.auth.passwordHash = hashHex;
                existing.validTokens = Array.from(new Set([...(existing.validTokens || []), token])).slice(-25);
                await saveDbStateForAccount(env, accKey, existing);
              } else {
                await saveDbStateForAccount(env, accKey, {
                  accountKey: normalizeAccountKey(accKey),
                  auth: {
                    loggedIn: true,
                    region,
                    email: userObj.email || email,
                    token,
                    refreshToken: loginObj?.data?.refreshToken || "",
                    user: userObj,
                    passwordSalt: saltHex,
                    passwordHash: hashHex
                  },
                  spools: [],
                  prints: [],
                  fileMetaCache: {},
                  liveSnapshotsByFile: {},
                  ignoredCloudTaskIds: [...DEFAULT_IGNORED_OLD_TASK_IDS],
                  manuallyDeletedTaskIds: [],
                  validTokens: [token],
                  subscription: { tier: "free", active: true }
                });
              }

              return withSecurityHeaders(Response.json({
                ok: true,
                region,
                token,
                refreshToken: loginObj?.data?.refreshToken || "",
                user: userObj,
                reusedSession: false
              }));
            }
          }
        } catch (cryptoErr) {
          console.warn("RSA/AES login error:", cryptoErr);
        }

        return withSecurityHeaders(Response.json({
          ok: false,
          error: "Credenziali non valide. Se hai creato l'account Elegoo con 'Accedi con Google', usa il tuo Token Cloud o la scheda Elegoo Slicer (PC)."
        }));
      } catch (err) {
        return withSecurityHeaders(Response.json({ ok: false, error: err.message || String(err) }, { status: 500 }));
      }
    }

    // 4. POST /api/cloud/proxy (Strictly restricted to read-only GET endpoints on whitelist, with token self-healing)
    if (url.pathname === "/api/cloud/proxy" && request.method === "POST") {
      try {
        const reqData = await request.json();
        const region = reqData.region || "intl";
        const reqToken = String(reqData.token || "").trim();
        const endpoint = reqData.endpoint || "";
        const accountKey = normalizeAccountKey(reqData.accountKey || "");

        if (!reqToken) {
          return withSecurityHeaders(Response.json({ code: 401, msg: "Missing token" }, { status: 401 }));
        }
        if (!isEndpointAllowed(endpoint)) {
          return withSecurityHeaders(Response.json({ code: 403, msg: "Endpoint non consentito (solo lettura)" }, { status: 403 }));
        }

        let activeToken = reqToken;
        let swappedToken = "";
        let existingState = null;

        if (accountKey) {
          existingState = await getDbStateForAccount(env, accountKey);
          if (
            existingState?.auth?.token &&
            existingState.auth.token !== reqToken &&
            Array.isArray(existingState.validTokens) &&
            existingState.validTokens.includes(reqToken)
          ) {
            activeToken = existingState.auth.token;
            swappedToken = activeToken;
          }
        }

        let data = await matrixFetch(region, activeToken, endpoint, "GET", null);

        // If Elegoo rejected the client's token with 401, check whether a newer token exists or auto-refresh via refreshToken
        if (data && (data.code === 401 || data.code === "401")) {
          if (!existingState) {
            existingState = await getDbStateForAccount(env, accountKey || reqToken);
          }
          if (
            !swappedToken &&
            existingState?.auth?.token &&
            existingState.auth.token !== reqToken &&
            Array.isArray(existingState.validTokens) &&
            existingState.validTokens.includes(reqToken)
          ) {
            const retried = await matrixFetch(region, existingState.auth.token, endpoint, "GET", null);
            if (retried && retried.code !== 401 && retried.code !== "401") {
              data = retried;
              swappedToken = existingState.auth.token;
            }
          }
          const isAuthorizedForRefresh = existingState && (
            existingState.auth?.token === reqToken ||
            (Array.isArray(existingState.validTokens) && existingState.validTokens.includes(reqToken))
          );
          if (data && (data.code === 401 || data.code === "401") && isAuthorizedForRefresh) {
            const refreshedTok = await tryRefreshElegooToken(env, accountKey || reqToken, existingState);
            if (refreshedTok) {
              const retriedRefresh = await matrixFetch(region, refreshedTok, endpoint, "GET", null);
              if (retriedRefresh && retriedRefresh.code !== 401 && retriedRefresh.code !== "401") {
                data = retriedRefresh;
                swappedToken = refreshedTok;
              }
            }
          }
        }

        if (swappedToken && data && typeof data === "object") {
          data._refreshedToken = swappedToken;
        }

        return withSecurityHeaders(Response.json(data));
      } catch (err) {
        return withSecurityHeaders(Response.json({ code: 500, msg: err.message || String(err) }, { status: 500 }));
      }
    }

    // 5. Fallback to static files in ./public
    const assetResp = await env.ASSETS.fetch(request);
    return withSecurityHeaders(assetResp);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      const accounts = await getAllAccountKeys(env);
      const processedCanonical = new Set();
      for (const accountKey of accounts) {
        try {
          const state = await getDbStateForAccount(env, accountKey);
          const canonical = state ? resolveCanonicalAccountKey(accountKey, state) : normalizeAccountKey(accountKey);
          if (!canonical || processedCanonical.has(canonical)) continue;
          processedCanonical.add(canonical);
          await syncAccountWithElegooCloud(env, canonical);
        } catch {}
      }
    })());
  }
};
