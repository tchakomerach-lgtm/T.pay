import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart' as crypto;
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';

import 'api/tpay_api_client.dart';
import 'api/pending_idempotency_keys.dart';

const _mfGreen = Color(0xff0f8f68);
const _mfMuted = Color(0xff718078);
final _uuid = RegExp(
  r'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
  caseSensitive: false,
);

class CommunityTontineMfScreen extends StatefulWidget {
  const CommunityTontineMfScreen({super.key, this.apiClient});

  final TPayApiClient? apiClient;

  @override
  State<CommunityTontineMfScreen> createState() => _CommunityTontineMfScreenState();
}

class _CommunityTontineMfScreenState extends State<CommunityTontineMfScreen> {
  final _group = TextEditingController();
  final _partner = TextEditingController();
  bool _loading = false;
  bool _busy = false;
  String? _error;
  Map<String, dynamic>? _portfolio;
  List<Map<String, dynamic>> _exceptions = [];
  List<Map<String, dynamic>> _onboarding = [];
  Map<String, dynamic>? _selectedOnboarding;
  List<Map<String, dynamic>> _documents = [];
  bool? _kycValid;
  String _documentType = 'LICENSE';

  late final PendingIdempotencyKeys _pendingKeys =
      PendingIdempotencyKeys(_newIdempotencyKey);

  String _newIdempotencyKey() =>
      'tpay-mf-${DateTime.now().microsecondsSinceEpoch}-${Random.secure().nextInt(1 << 32)}';

  String get _root =>
      '/v1/community-tontine-mf/groups/${Uri.encodeComponent(_group.text.trim())}'
      '/partners/${Uri.encodeComponent(_partner.text.trim())}';

  String get _onboardingPath => '$_root/onboarding';

  @override
  void dispose() {
    _group.dispose();
    _partner.dispose();
    super.dispose();
  }

  Future<Map<String, dynamic>> _requestJson(
    Future<dynamic> Function() send,
  ) async {
    final response = await send();
    final raw = await response.transform(utf8.decoder).join();
    final decoded = jsonDecode(raw);
    if (response.statusCode < 200 || response.statusCode >= 300) {
      var code = 'COMMUNITY_TONTINE_MF_HTTP_${response.statusCode}';
      if (decoded is Map &&
          decoded['error'] is Map &&
          decoded['error']['code'] is String) {
        code = decoded['error']['code'] as String;
      }
      throw StateError(code);
    }
    if (decoded is! Map<String, dynamic>) {
      throw StateError('COMMUNITY_TONTINE_MF_RESPONSE_INVALID');
    }
    return decoded;
  }

  Future<Map<String, dynamic>> _get(String path) async {
    final client = widget.apiClient;
    if (client == null) throw StateError('SESSION_AUTHENTIFIEE_REQUISE');
    return _requestJson(() => client.get(path));
  }

  Future<void> _load() async {
    if (widget.apiClient == null) {
      setState(() => _error = 'SESSION_AUTHENTIFIEE_REQUISE');
      return;
    }
    final group = _group.text.trim();
    final partner = _partner.text.trim();
    if (!_uuid.hasMatch(group) || !_uuid.hasMatch(partner)) {
      setState(() => _error = 'UUID du groupe et de la microfinance requis.');
      return;
    }

    setState(() {
      _loading = true;
      _error = null;
      _portfolio = null;
      _exceptions = [];
      _onboarding = [];
      _selectedOnboarding = null;
      _documents = [];
      _kycValid = null;
    });

    try {
      final query = '?microfinanceId=${Uri.encodeQueryComponent(partner)}';
      final results = await Future.wait([
        _get('/v1/community-tontine-mf/groups/${Uri.encodeComponent(group)}/portfolio$query'),
        _get('/v1/community-tontine-mf/groups/${Uri.encodeComponent(group)}/reconciliation$query'),
        _get(_onboardingPath),
      ]);
      final portfolioData = results[0]['data'];
      final portfolio = portfolioData is Map ? portfolioData['portfolio'] : null;
      if (portfolio is! Map) {
        throw StateError('COMMUNITY_TONTINE_MF_PORTFOLIO_INVALID');
      }
      final reconData = results[1]['data'];
      final rawExceptions = reconData is Map ? reconData['items'] : null;
      final onboardingData = results[2]['data'];
      final rawOnboarding = onboardingData is Map ? onboardingData['items'] : null;
      if (!mounted) return;
      setState(() {
        _portfolio = Map<String, dynamic>.from(portfolio);
        _exceptions = rawExceptions is List
            ? rawExceptions.whereType<Map>().map(Map<String, dynamic>.from).toList()
            : [];
        _onboarding = rawOnboarding is List
            ? rawOnboarding.whereType<Map>().map(Map<String, dynamic>.from).toList()
            : [];
      });
    } catch (error) {
      if (mounted) setState(() => _error = error.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _loadOnboardingDetail(String id) async {
    setState(() {
      _busy = true;
      _error = null;
      _selectedOnboarding = null;
      _documents = [];
    });
    try {
      final body = await _get('$_onboardingPath/${Uri.encodeComponent(id)}');
      final data = body['data'];
      final onboarding = data is Map ? data['onboarding'] : null;
      final docs = data is Map ? data['documents'] : null;
      if (onboarding is! Map) {
        throw StateError('COMMUNITY_TONTINE_MF_ONBOARDING_DETAIL_INVALID');
      }
      if (!mounted) return;
      setState(() {
        _selectedOnboarding = Map<String, dynamic>.from(onboarding);
        _documents = docs is List
            ? docs.whereType<Map>().map(Map<String, dynamic>.from).toList()
            : [];
        _kycValid = data is Map && data['kycValid'] is bool ? data['kycValid'] as bool : null;
      });
    } catch (error) {
      if (mounted) setState(() => _error = error.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _reviewDocument(String documentId, String decision) async {
    final client = widget.apiClient;
    final onboarding = _selectedOnboarding;
    if (client == null || onboarding == null) return;
    final onboardingId = onboarding['id'].toString();
    final path = '$_onboardingPath/${Uri.encodeComponent(onboardingId)}/documents/${Uri.encodeComponent(documentId)}/review';
    final reason = decision == 'VERIFIED'
        ? 'Pièce contrôlée et conforme'
        : 'Pièce non conforme après contrôle';
    final payload = <String, dynamic>{'decision': decision, 'reason': reason};
    final key = _pendingKeys.forCommand(path, payload);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await _requestJson(() => client.post(path, payload, key));
      _pendingKeys.complete(path, payload);
      await _loadOnboardingDetail(onboardingId);
    } catch (error) {
      if (mounted) setState(() => _error = error.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _uploadDocument() async {
    final client = widget.apiClient;
    final onboarding = _selectedOnboarding;
    if (client == null || onboarding == null) return;

    final result = await FilePicker.platform.pickFiles(
      type: FileType.custom,
      allowedExtensions: const ['pdf', 'jpg', 'jpeg', 'png'],
      withData: true,
      allowMultiple: false,
    );
    if (result == null || result.files.isEmpty) return;
    if (!mounted) return;
    final file = result.files.single;
    final bytes = file.bytes;
    if (bytes == null || bytes.isEmpty || bytes.length > 15 * 1024 * 1024) {
      setState(() => _error = 'Fichier vide, illisible ou supérieur à 15 Mio.');
      return;
    }
    final extension = (file.extension ?? '').toLowerCase();
    final mediaType = extension == 'pdf'
        ? 'application/pdf'
        : extension == 'png'
            ? 'image/png'
            : (extension == 'jpg' || extension == 'jpeg')
                ? 'image/jpeg'
                : '';
    if (mediaType.isEmpty) {
      setState(() => _error = 'Format de document non autorisé.');
      return;
    }

    String? documentExpiresAt;
    if (_documentType == 'LICENSE') {
      final today = DateTime.now();
      final selectedExpiry = await showDatePicker(
        context: context,
        initialDate: DateTime(today.year + 1, today.month, today.day),
        firstDate: DateTime(today.year, today.month, today.day),
        lastDate: DateTime(today.year + 30, today.month, today.day),
        helpText: 'Date d’expiration de la licence',
      );
      if (selectedExpiry == null) return;
      documentExpiresAt = DateTime.utc(
        selectedExpiry.year, selectedExpiry.month, selectedExpiry.day, 23, 59, 59, 999,
      ).toIso8601String();
    }

    final id = onboarding['id'].toString();
    final digest = crypto.sha256.convert(bytes).toString();
    final path = '$_onboardingPath/${Uri.encodeComponent(id)}/documents';
    final payload = <String, dynamic>{'documentType': _documentType, 'sha256': digest, if (documentExpiresAt != null) 'documentExpiresAt': documentExpiresAt};
    final key = _pendingKeys.forCommand(path, payload);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final response = await client.postBinary(
        path,
        bytes,
        mediaType: mediaType,
        documentType: _documentType,
        idempotencyKey: key,
        documentExpiresAt: documentExpiresAt,
      );
      final raw = await response.transform(utf8.decoder).join();
      final decoded = jsonDecode(raw);
      if (response.statusCode < 200 || response.statusCode >= 300) {
        throw StateError('COMMUNITY_TONTINE_MF_UPLOAD_FAILED_${response.statusCode}');
      }
      final data = decoded is Map ? decoded['data'] : null;
      final document = data is Map ? data['document'] : null;
      if (document is! Map || document['id'] == null) {
        throw StateError('COMMUNITY_TONTINE_MF_UPLOAD_RESPONSE_INVALID');
      }
      _pendingKeys.complete(path, payload);
      await _loadOnboardingDetail(id);
    } catch (error) {
      if (mounted) setState(() => _error = error.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _metric(String label, String value) => Card(
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label.toUpperCase(),
                  style: const TextStyle(
                      fontSize: 9,
                      letterSpacing: .6,
                      color: _mfMuted,
                      fontWeight: FontWeight.w800)),
              const SizedBox(height: 7),
              Text(value,
                  style: const TextStyle(
                      fontSize: 17,
                      fontWeight: FontWeight.w900,
                      color: _mfGreen)),
            ],
          ),
        ),
      );

  @override
  Widget build(BuildContext context) {
    final portfolio = _portfolio;
    final currency = (portfolio?['currency'] ?? 'XOF').toString();
    String value(String key) => portfolio?[key]?.toString() ?? '—';

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: double.infinity,
          padding: const EdgeInsets.all(18),
          decoration: BoxDecoration(
            gradient: const LinearGradient(
                colors: [Color(0xff103d35), _mfGreen, Color(0xff43b88c)]),
            borderRadius: BorderRadius.circular(18),
          ),
          child: const Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text('MICROFINANCE · PARTENARIATS',
                  style: TextStyle(
                      color: Colors.white70,
                      fontSize: 9,
                      letterSpacing: 1.1,
                      fontWeight: FontWeight.w800)),
              SizedBox(height: 8),
              Text('Tontines communautaires indépendantes',
                  style: TextStyle(
                      color: Colors.white,
                      fontSize: 20,
                      fontWeight: FontWeight.w900)),
              SizedBox(height: 6),
              Text('Portefeuille du partenaire choisi par les membres.',
                  style: TextStyle(color: Colors.white70, fontSize: 11)),
            ],
          ),
        ),
        const SizedBox(height: 12),
        const Card(
          child: Padding(
            padding: EdgeInsets.all(12),
            child: Text(
              'La communauté conserve la gouvernance, les votes, l’admission et la rotation des bénéficiaires. Chaque microfinance ne consulte que son périmètre autorisé.',
              style: TextStyle(fontSize: 11, color: _mfMuted),
            ),
          ),
        ),
        TextField(
            controller: _group,
            decoration: const InputDecoration(
                labelText: 'UUID du groupe communautaire',
                prefixIcon: Icon(Icons.groups_outlined))),
        const SizedBox(height: 8),
        TextField(
            controller: _partner,
            decoration: const InputDecoration(
                labelText: 'UUID de la microfinance partenaire',
                prefixIcon: Icon(Icons.account_balance_outlined))),
        const SizedBox(height: 10),
        FilledButton.icon(
          onPressed: _loading ? null : _load,
          icon: const Icon(Icons.sync),
          label: Text(_loading ? 'Chargement…' : 'Charger le portefeuille'),
        ),
        if (_loading) const LinearProgressIndicator(),
        if (_error != null)
          Card(
            color: const Color(0xffffefed),
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Text(_error!,
                  style: const TextStyle(color: Color(0xffa33327))),
            ),
          ),
        if (portfolio != null) ...[
          const SizedBox(height: 14),
          Text('PORTEFEUILLE AUTORISÉ · $currency',
              style:
                  const TextStyle(fontWeight: FontWeight.w900, fontSize: 14)),
          GridView.count(
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            crossAxisCount: 2,
            childAspectRatio: 1.8,
            crossAxisSpacing: 8,
            mainAxisSpacing: 8,
            children: [
              _metric('Membres actifs', value('activeMembers')),
              _metric('Cotisations dues', '${value('dueContributionMinor')} $currency'),
              _metric('Confirmées', '${value('confirmedContributionMinor')} $currency'),
              _metric('En attente', '${value('pendingContributionMinor')} $currency'),
              _metric('Retards', value('missedContributionCount')),
              _metric('Décaissements planifiés', '${value('scheduledPayoutMinor')} $currency'),
              _metric('Éligibles', '${value('eligiblePayoutMinor')} $currency'),
              _metric('Exceptions', value('unsettledExceptionCount')),
            ],
          ),
          const SizedBox(height: 12),
          Text('DOSSIERS PARTENAIRES (${_onboarding.length})',
              style:
                  const TextStyle(fontWeight: FontWeight.w900, fontSize: 13)),
          for (final item in _onboarding)
            Card(
              child: ListTile(
                leading: const Icon(Icons.assignment_outlined,
                    color: _mfGreen),
                title: Text((item['legal_name'] ?? 'Partenaire').toString()),
                subtitle: Text(
                    '${item['registration_number']} · ${item['country_code']} · ${item['status']}'),
                trailing: const Icon(Icons.chevron_right),
                onTap: _busy
                    ? null
                    : () => _loadOnboardingDetail(item['id'].toString()),
              ),
            ),
          if (_selectedOnboarding != null) ...[
            Card(
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                        '${_selectedOnboarding!['legal_name']} · ${_selectedOnboarding!['status']}',
                        style: const TextStyle(fontWeight: FontWeight.w900)),
                    const SizedBox(height: 8),
                    if (_selectedOnboarding!['status'] == 'APPROVED' && _kycValid == false)
                      const Padding(
                        padding: EdgeInsets.only(bottom: 8),
                        child: Text('Accès opérationnel suspendu : pièce KYC expirée ou en attente de vérification. Le rapprochement des opérations existantes reste consultable.', style: TextStyle(color: Colors.red, fontWeight: FontWeight.w700)),
                      ),
                    const Text('Justificatifs privés',
                        style: TextStyle(fontWeight: FontWeight.w800)),
                    for (final doc in _documents)
                      ListTile(
                        dense: true,
                        title: Text((doc['document_type'] ?? 'Document').toString()),
                        subtitle: Text(
                          '${(doc['review_status'] ?? 'PENDING')} · ${doc['expires_at'] ?? 'Validité non renseignée'} · v${doc['document_version'] ?? 1}',
                        ),
                        trailing: (( _selectedOnboarding!['status'] == 'UNDER_REVIEW' ||
                            _selectedOnboarding!['status'] == 'APPROVED') &&
                            doc['review_status'] == 'PENDING')
                            ? Wrap(
                                spacing: 2,
                                children: [
                                  IconButton(
                                    tooltip: 'Valider la pièce',
                                    onPressed: _busy ? null : () => _reviewDocument(doc['id'].toString(), 'VERIFIED'),
                                    icon: const Icon(Icons.check_circle_outline),
                                  ),
                                  IconButton(
                                    tooltip: 'Rejeter la pièce',
                                    onPressed: _busy ? null : () => _reviewDocument(doc['id'].toString(), 'REJECTED'),
                                    icon: const Icon(Icons.cancel_outlined),
                                  ),
                                ],
                              )
                            : null,
                      ),
                    DropdownButtonFormField<String>(
                      initialValue: _documentType,
                      decoration:
                          const InputDecoration(labelText: 'Type de pièce'),
                      items: const [
                        DropdownMenuItem(
                            value: 'LICENSE', child: Text('Licence / agrément')),
                        DropdownMenuItem(
                            value: 'REGISTRATION_CERTIFICATE',
                            child: Text('Certificat d’enregistrement')),
                        DropdownMenuItem(
                            value: 'SIGNATORY_MANDATE',
                            child: Text('Mandat du signataire')),
                        DropdownMenuItem(
                            value: 'CONTRACT_SIGNED',
                            child: Text('Contrat signé')),
                        DropdownMenuItem(
                            value: 'TAX_DOCUMENT',
                            child: Text('Document fiscal')),
                        DropdownMenuItem(
                            value: 'OTHER', child: Text('Autre')),
                      ],
                      onChanged: _busy
                          ? null
                          : (value) =>
                              setState(() => _documentType = value ?? 'LICENSE'),
                    ),
                    const SizedBox(height: 8),
                    OutlinedButton.icon(
                      onPressed: _busy ? null : _uploadDocument,
                      icon: const Icon(Icons.upload_file),
                      label: const Text('Téléverser un justificatif'),
                    ),
                  ],
                ),
              ),
            ),
          ],
          const SizedBox(height: 12),
          Text('RAPPROCHEMENTS OUVERTS (${_exceptions.length})',
              style:
                  const TextStyle(fontWeight: FontWeight.w900, fontSize: 13)),
          for (final item in _exceptions)
            Card(
              child: ListTile(
                leading:
                    const Icon(Icons.compare_arrows, color: _mfGreen),
                title: Text(
                    (item['external_reference'] ?? item['id'] ?? 'Écart')
                        .toString()),
                subtitle: Text(
                    '${item['state']} · attendu ${item['expected_minor']} ${item['currency']} · observé ${item['observed_minor']} ${item['currency']}'),
              ),
            ),
        ],
        if (_busy) const LinearProgressIndicator(),
        const SizedBox(height: 12),
        const Card(
          child: Padding(
            padding: EdgeInsets.all(12),
            child: Text(
              'Cette interface consulte les données autorisées et transmet les justificatifs au service sécurisé. Elle ne confirme aucun paiement et ne réalise aucune écriture comptable. Les collectes, KYC, décaissements et règlements restent soumis à leurs services métier et au Financial Core.',
              style: TextStyle(fontSize: 10, color: _mfMuted),
            ),
          ),
        ),
      ],
    );
  }
}
