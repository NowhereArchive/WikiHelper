UPDATE requests
SET requester_hash = 'legacy-redacted'
WHERE requester_hash NOT LIKE 'hmac-v1:%';

DELETE FROM request_rate_limits
WHERE requester_hash NOT LIKE 'hmac-v1:%';
