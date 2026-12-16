# crypto

Computes SHA-256/SHA-512 hashes, HMAC signatures, and UUIDs using `Bun.CryptoHasher`.

```yaml
nodes:
  - name: SignPayload
    type: crypto
    params:
      action: hmac
      algorithm: sha256
      value: "={{ JSON.stringify($json) }}"
      secret: "={{ $secrets.webhook.secret }}"
      destinationField: signature
```
