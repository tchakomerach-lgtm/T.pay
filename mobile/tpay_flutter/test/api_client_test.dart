import 'package:flutter_test/flutter_test.dart';
import 'package:tpay_mobile/api/tpay_api_client.dart';

void main() {
  test('rejects HTTP endpoints', () {
    expect(
      () => TPayApiClient(
        baseUrl: 'http://localhost:8443',
        accessToken: 'x',
        expiresAt: DateTime.now().add(const Duration(hours: 1)),
      ),
      throwsArgumentError,
    );
  });

  test('rejects expired sessions', () {
    expect(
      () => TPayApiClient(
        baseUrl: 'https://localhost:8443',
        accessToken: 'x',
        expiresAt: DateTime.now().subtract(const Duration(minutes: 1)),
      ),
      throwsArgumentError,
    );
  });

  test('binary upload client rejects unsupported media and oversized bytes before network access', () async {
    final client = TPayApiClient(
      baseUrl: 'https://localhost:8443',
      accessToken: 'x',
      expiresAt: DateTime.now().add(const Duration(hours: 1)),
    );
    await expectLater(
      client.postBinary('/v1/upload', [1], mediaType: 'text/plain', documentType: 'OTHER', idempotencyKey: 'upload-key-0001'),
      throwsArgumentError,
    );
    await expectLater(
      client.postBinary('/v1/upload', [1], mediaType: 'application/pdf', documentType: 'UNKNOWN', idempotencyKey: 'upload-key-0004'),
      throwsArgumentError,
    );
    await expectLater(
      client.postBinary('/v1/upload', List<int>.filled(15 * 1024 * 1024 + 1, 0), mediaType: 'application/pdf', documentType: 'OTHER', idempotencyKey: 'upload-key-0002'),
      throwsArgumentError,
    );
    await expectLater(
      client.postBinary('/v1/upload', [], mediaType: 'application/pdf', documentType: 'OTHER', idempotencyKey: 'upload-key-0003'),
      throwsArgumentError,
    );
    client.close();
  });
}
