const crypto = require("crypto");

/**
 * SkySensor Offline License Verifier (Section 2.6 & 2.7)
 *
 * INVARIANT: 1 License = 1 Physical SkySensor.
 * Manufacturer private signing keys are NEVER present in SkySensor Companion
 * (they live strictly inside SkySensor Factory Studio / HSM).
 * Companion only verifies Ed25519 signatures using the manufacturer public key.
 */

function verifySignedLicense(licensePayload, signatureBase64, manufacturerPublicKeyPem, expectedDeviceId = null) {
  if (!licensePayload || !signatureBase64 || !manufacturerPublicKeyPem) {
    return { valid: false, reason: "missing_license_or_key" };
  }
  try {
    const canonical = JSON.stringify(licensePayload);
    const sigOk = crypto.verify(
      null,
      Buffer.from(canonical, "utf8"),
      manufacturerPublicKeyPem,
      Buffer.from(signatureBase64, "base64")
    );
    if (!sigOk) return { valid: false, reason: "invalid_signature" };

    if (expectedDeviceId && licensePayload.device_id !== expectedDeviceId) {
      return { valid: false, reason: "device_identity_mismatch" };
    }
    if (licensePayload.revoked) {
      return { valid: false, reason: "license_revoked" };
    }
    if (licensePayload.expires_at && Date.now() > Date.parse(licensePayload.expires_at)) {
      return { valid: false, reason: "license_expired" };
    }
    return {
      valid: true,
      deviceId: licensePayload.device_id,
      tier: licensePayload.tier || "standard",
      offlineCoreAllowed: true,
      boundToHardware: true,
    };
  } catch (err) {
    return { valid: false, reason: err.message };
  }
}

module.exports = { verifySignedLicense };
