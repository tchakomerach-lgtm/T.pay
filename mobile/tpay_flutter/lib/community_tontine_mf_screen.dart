import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';
import 'package:crypto/crypto.dart' as crypto;
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';
import 'api/tpay_api_client.dart';
import 'api/pending_idempotency_keys.dart';

const _mfGreen=Color(0xff0f8f68);
const _mfMuted=Color(0xff718078);
final _uuid=RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',caseSensitive:false);

class CommunityTontineMfScreen extends StatefulWidget{
 const CommunityTontineMfScreen({super.key,this.apiClient});
 final TPayApiClient? apiClient;
 @override State<CommunityTontineMfScreen> createState()=>_CommunityTontineMfScreenState();
}

class _CommunityTontineMfScreenState extends State<CommunityTontineMfScreen>{
 final _group=TextEditingController();
 final _partner=TextEditingController();
 final _inviteActorId=TextEditingController();
 final _revokeInvitationId=TextEditingController();
 final _revokeAccessId=TextEditingController();
 final _inviteExpiry=TextEditingController(text:DateTime.now().add(const Duration(days:1)).toUtc().toIso8601String());
 final _acceptInvitationId=TextEditingController();
 final _acceptToken=TextEditingController();
 final _consentVersion=TextEditingController(text:'community-tontine-mf-v1');
 bool _loading=false,_detailLoading=false,_commandBusy=false,_consentAccepted=false;
 String? _error,_onboardingError,_portfolioError,_reconciliationError,_oneTimeToken,_oneTimeInvitationId;
 String _inviteRole='kyc_officer',_documentType='LICENSE';
 Map<String,dynamic>? _portfolio,_selectedOnboarding;
 List<Map<String,dynamic>> _exceptions=[],_onboarding=[],_onboardingDocuments=[];
 final Set<String> _viewedDocumentIds=<String>{};
 late final PendingIdempotencyKeys _pendingKeys=PendingIdempotencyKeys(_idempotencyKey);

 @override void dispose(){
  _group.dispose();_partner.dispose();_inviteActorId.dispose();_revokeInvitationId.dispose();_revokeAccessId.dispose();_inviteExpiry.dispose();_acceptInvitationId.dispose();_acceptToken.dispose();_consentVersion.dispose();super.dispose();
 }
 String _idempotencyKey()=>'tpay-mf-' + DateTime.now().microsecondsSinceEpoch.toString() + '-' + Random.secure().nextInt(1<<32).toString();
 String get _root=>'/v1/community-tontine-mf/groups/' + Uri.encodeComponent(_group.text.trim()) + '/partners/' + Uri.encodeComponent(_partner.text.trim());
 String get _onboardingPath=>_root + '/onboarding';
 bool get _scopeValid=>_uuid.hasMatch(_group.text.trim())&&_uuid.hasMatch(_partner.text.trim());

 Future<Map<String,dynamic>> _decodeJson(HttpClientResponse response)async{
  final raw=await response.transform(utf8.decoder).join();
  dynamic decoded;
  try{decoded=jsonDecode(raw);}catch(_){throw StateError('COMMUNITY_TONTINE_MF_RESPONSE_INVALID');}
  if(response.statusCode<200||response.statusCode>=300){
   var code='COMMUNITY_TONTINE_MF_HTTP_' + response.statusCode.toString();
   if(decoded is Map&&decoded['error'] is Map&&decoded['error']['code'] is String)code=decoded['error']['code'] as String;
   throw StateError(code);
  }
  if(decoded is! Map<String,dynamic>)throw StateError('COMMUNITY_TONTINE_MF_RESPONSE_INVALID');
  return decoded;
 }
 Future<Map<String,dynamic>> _get(String path)async{
  if(widget.apiClient==null)throw StateError('SESSION_AUTHENTIFIEE_REQUISE');
  return _decodeJson(await widget.apiClient!.get(path));
 }
 Future<Map<String,dynamic>> _postJson(String path,Map<String,dynamic> payload)async{
  if(widget.apiClient==null)throw StateError('SESSION_AUTHENTIFIEE_REQUISE');
  final key=_pendingKeys.forCommand(path,payload);
  final result=await _decodeJson(await widget.apiClient!.post(path,payload,key));
  _pendingKeys.complete(path,payload);
  return result;
 }
 Future<void> _load()async{
  if(widget.apiClient==null){setState(()=>_error='SESSION_AUTHENTIFIEE_REQUISE');return;}
  if(!_scopeValid){setState(()=>_error='UUID_GROUPE_ET_MICROFINANCE_REQUIS');return;}
  setState((){_loading=true;_error=null;_onboardingError=null;_portfolioError=null;_reconciliationError=null;_portfolio=null;_exceptions=[];_onboarding=[];_selectedOnboarding=null;_onboardingDocuments=[];_viewedDocumentIds.clear();});
  final group=_group.text.trim(),partner=_partner.text.trim();
  final query='?microfinanceId=' + Uri.encodeQueryComponent(partner);
  final failures=<String>[];
  Map<String,dynamic>? portfolio;
  List<Map<String,dynamic>> exceptions=[],onboarding=[];
  try{
   try{
    final body=await _get('/v1/community-tontine-mf/groups/' + Uri.encodeComponent(group) + '/partners/' + Uri.encodeComponent(partner) + '/onboarding');
    final data=body['data'];final items=data is Map?data['items']:null;
    onboarding=items is List?items.whereType<Map>().map((e)=>Map<String,dynamic>.from(e)).toList():[];
   }catch(error){_onboardingError=error.toString();failures.add(error.toString());}
   try{
    final body=await _get('/v1/community-tontine-mf/groups/' + Uri.encodeComponent(group) + '/portfolio' + query);
    final data=body['data'];final item=data is Map?data['portfolio']:null;
    if(item is Map)portfolio=Map<String,dynamic>.from(item);
   }catch(error){_portfolioError=error.toString();failures.add(error.toString());}
   try{
    final body=await _get('/v1/community-tontine-mf/groups/' + Uri.encodeComponent(group) + '/reconciliation' + query);
    final data=body['data'];final items=data is Map?data['items']:null;
    exceptions=items is List?items.whereType<Map>().map((e)=>Map<String,dynamic>.from(e)).toList():[];
   }catch(error){_reconciliationError=error.toString();failures.add(error.toString());}
   if(!mounted)return;
   setState((){
    _portfolio=portfolio;_exceptions=exceptions;_onboarding=onboarding;
    if(failures.length==3)_error=failures.first;
   });
  }finally{if(mounted)setState(()=>_loading=false);}
 }
 Future<void> _loadOnboardingDetail(String id)async{
  if(widget.apiClient==null||!_scopeValid||!_uuid.hasMatch(id))return;
  setState((){_detailLoading=true;_selectedOnboarding=null;_onboardingDocuments=[];_viewedDocumentIds.clear();_error=null;});
  try{
   final body=await _get(_onboardingPath + '/' + Uri.encodeComponent(id));
   final data=body['data'];final onboarding=data is Map?data['onboarding']:null;final documents=data is Map?data['documents']:null;
   if(onboarding is! Map)throw StateError('COMMUNITY_TONTINE_MF_ONBOARDING_DETAIL_INVALID');
   if(!mounted)return;
   setState((){
    _selectedOnboarding=Map<String,dynamic>.from(onboarding);
    _onboardingDocuments=documents is List?documents.whereType<Map>().map((e)=>Map<String,dynamic>.from(e)).toList():[];
   });
  }catch(error){if(mounted)setState(()=>_error=error.toString());}
  finally{if(mounted)setState(()=>_detailLoading=false);}
 }
 Future<void> _createDraft()async{
  if(!_scopeValid){setState(()=>_error='COMMUNITY_TONTINE_MF_PARTNER_SCOPE_INVALID');return;}
  final formKey=GlobalKey<FormState>();
  final legal=TextEditingController(),registration=TextEditingController(),country=TextEditingController(text:'TG'),email=TextEditingController(),phone=TextEditingController();
  final values=await showDialog<Map<String,String>>(context:context,builder:(ctx)=>AlertDialog(
   title:const Text('Nouveau dossier partenaire'),
   content:Form(key:formKey,child:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
    TextFormField(controller:legal,decoration:const InputDecoration(labelText:'Raison sociale'),validator:(v)=>v==null||v.trim().length<2?'Nom légal requis':null),
    TextFormField(controller:registration,decoration:const InputDecoration(labelText:'Numéro d’enregistrement'),validator:(v)=>v==null||v.trim().isEmpty?'Numéro requis':null),
    TextFormField(controller:country,maxLength:2,decoration:const InputDecoration(labelText:'Code pays ISO-2'),validator:(v)=>v==null||!RegExp(r'^[A-Za-z]{2}$').hasMatch(v.trim())?'Code pays invalide':null),
    TextFormField(controller:email,decoration:const InputDecoration(labelText:'E-mail (facultatif)')),
    TextFormField(controller:phone,decoration:const InputDecoration(labelText:'Téléphone (facultatif)')),
   ]))),
   actions:[
    TextButton(onPressed:()=>Navigator.pop(ctx),child:const Text('Annuler')),
    FilledButton(onPressed:(){if(formKey.currentState?.validate()!=true)return;Navigator.pop(ctx,{'legalName':legal.text.trim(),'registrationNumber':registration.text.trim(),'countryCode':country.text.trim().toUpperCase(),'contactEmail':email.text.trim(),'contactPhone':phone.text.trim()});},child:const Text('Créer le dossier')),
   ],
  ));
  legal.dispose();registration.dispose();country.dispose();email.dispose();phone.dispose();
  if(values==null)return;
  setState(()=>_commandBusy=true);
  try{
   final body=await _postJson(_onboardingPath + '/drafts',Map<String,dynamic>.from(values));
   final data=body['data'];final item=data is Map?data['onboarding']:null;final id=item is Map?item['id']:null;
   await _load();if(id is String)await _loadOnboardingDetail(id);
  }catch(error){if(mounted)setState(()=>_error=error.toString());}
  finally{if(mounted)setState(()=>_commandBusy=false);}
 }
 Future<void> _inviteStaff()async{
  final actor=_inviteActorId.text.trim(),expiry=DateTime.tryParse(_inviteExpiry.text.trim());
  if(!_scopeValid||!_uuid.hasMatch(actor)||expiry==null||!expiry.isAfter(DateTime.now())){setState(()=>_error='COMMUNITY_TONTINE_MF_INVITATION_INPUT_INVALID');return;}
  setState(()=>_commandBusy=true);_oneTimeToken=null;
  try{
   final body=await _postJson(_root + '/invitations',{'actorId':actor,'role':_inviteRole,'expiresAt':expiry.toUtc().toIso8601String()});
   final data=body['data'];final token=data is Map?data['oneTimeToken']:null;final invitation=data is Map?data['invitation']:null;final invitationId=invitation is Map?invitation['id']:null;
   if(token is! String||token.isEmpty||invitationId is! String)throw StateError('COMMUNITY_TONTINE_MF_INVITATION_TOKEN_MISSING');
   if(mounted)setState((){_oneTimeToken=token;_oneTimeInvitationId=invitationId;_revokeInvitationId.text=invitationId;});
   _inviteActorId.clear();
  }catch(error){if(mounted)setState(()=>_error=error.toString());}
  finally{if(mounted)setState(()=>_commandBusy=false);}
 }
 Future<void> _acceptInvitation()async{
  final id=_acceptInvitationId.text.trim(),token=_acceptToken.text.trim(),partner=_partner.text.trim(),consent=_consentVersion.text.trim();
  if(!_uuid.hasMatch(id)||!_uuid.hasMatch(partner)||token.isEmpty||consent.isEmpty||!_consentAccepted){setState(()=>_error='COMMUNITY_TONTINE_MF_INVITATION_ACCEPT_INPUT_INVALID');return;}
  setState(()=>_commandBusy=true);
  try{
   await _postJson('/v1/community-tontine-mf/invitations/' + Uri.encodeComponent(id) + '/accept',{'microfinanceId':partner,'token':token,'consentVersion':consent});
   _acceptInvitationId.clear();_acceptToken.clear();
   if(mounted){setState(()=>_consentAccepted=false);ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content:Text('Invitation acceptée. Le droit temporaire a été révoqué.')));}
  }catch(error){if(mounted)setState(()=>_error=error.toString());}
  finally{if(mounted)setState(()=>_commandBusy=false);}
 }
 Future<void> _revokeInvitation()async{
  final id=_revokeInvitationId.text.trim();
  if(!_scopeValid||!_uuid.hasMatch(id)){setState(()=>_error='COMMUNITY_TONTINE_MF_INVITATION_ID_INVALID');return;}
  setState(()=>_commandBusy=true);
  try{await _postJson(_root + '/invitations/' + Uri.encodeComponent(id) + '/revoke',{});_revokeInvitationId.clear();}
  catch(error){if(mounted)setState(()=>_error=error.toString());}
  finally{if(mounted)setState(()=>_commandBusy=false);}
 }
 Future<void> _revokeAccess()async{
  final id=_revokeAccessId.text.trim();
  if(!_scopeValid||!_uuid.hasMatch(id)){setState(()=>_error='COMMUNITY_TONTINE_MF_ACCESS_ID_INVALID');return;}
  setState(()=>_commandBusy=true);
  try{await _postJson(_root + '/access/' + Uri.encodeComponent(id) + '/revoke',{});_revokeAccessId.clear();}
  catch(error){if(mounted)setState(()=>_error=error.toString());}
  finally{if(mounted)setState(()=>_commandBusy=false);}
 }
 Future<void> _uploadDocument()async{
  if(widget.apiClient==null||_selectedOnboarding==null||!_scopeValid)return;
  final onboardingId=(_selectedOnboarding!['id']??'').toString();
  if(!_uuid.hasMatch(onboardingId)||_selectedOnboarding!['status']!='DRAFT'){setState(()=>_error='COMMUNITY_TONTINE_MF_ONBOARDING_NOT_EDITABLE');return;}
  final picked=await FilePicker.platform.pickFiles(type:FileType.custom,allowedExtensions:const ['pdf','jpg','jpeg','png'],withData:true);
  if(picked==null||picked.files.isEmpty)return;
  final file=picked.files.single;
  Uint8List? bytes=file.bytes;
  if(bytes==null&&file.path!=null)bytes=await File(file.path!).readAsBytes();
  if(bytes==null||bytes.isEmpty||bytes.length>15*1024*1024){setState(()=>_error='FICHIER_VIDE_OU_SUPERIEUR_A_15_MIO');return;}
  final name=file.name.toLowerCase();
  final mediaType=name.endsWith('.pdf')?'application/pdf':(name.endsWith('.png')?'image/png':(name.endsWith('.jpg')||name.endsWith('.jpeg')?'image/jpeg':''));
  if(mediaType.isEmpty){setState(()=>_error='TYPE_DOCUMENT_NON_AUTORISE');return;}
  setState(()=>_commandBusy=true);
  try{
   final digest=crypto.sha256.convert(bytes).toString();
   final key='tpay-' + onboardingId + '-' + crypto.sha256.convert(utf8.encode(_documentType + '|' + digest)).toString();
   final path=_onboardingPath + '/' + Uri.encodeComponent(onboardingId) + '/documents';
   final response=await widget.apiClient!.postBinary(path,bytes,mediaType:mediaType,documentType:_documentType,idempotencyKey:key);
   final body=await _decodeJson(response);final data=body['data'];final document=data is Map?data['document']:null;final documentId=document is Map?document['id']:null;
   if(documentId is! String||!_uuid.hasMatch(documentId))throw StateError('COMMUNITY_TONTINE_MF_DOCUMENT_UPLOAD_RESPONSE_INVALID');
   await _loadOnboardingDetail(onboardingId);
   if(_documentType=='CONTRACT_SIGNED')await _attachContract(documentId);
  }catch(error){if(mounted)setState(()=>_error=error.toString());}
  finally{if(mounted)setState(()=>_commandBusy=false);}
 }
 Future<void> _previewDocument(String documentId)async{
  final onboardingId=(_selectedOnboarding?['id']??'').toString();
  if(!_scopeValid||!_uuid.hasMatch(onboardingId)||!_uuid.hasMatch(documentId))return;
  setState(()=>_commandBusy=true);
  try{
   final path=_onboardingPath + '/' + Uri.encodeComponent(onboardingId) + '/documents/' + Uri.encodeComponent(documentId) + '/content';
   final response=await widget.apiClient!.get(path);
   if(response.statusCode<200||response.statusCode>=300)throw StateError('COMMUNITY_TONTINE_MF_DOCUMENT_PREVIEW_HTTP_' + response.statusCode.toString());
   final bytes=await response.fold<BytesBuilder>(BytesBuilder(),(builder,chunk){builder.add(chunk);return builder;}).then((builder)=>builder.takeBytes());
   if(bytes.isEmpty||bytes.length>15*1024*1024)throw StateError('COMMUNITY_TONTINE_MF_DOCUMENT_PREVIEW_SIZE_INVALID');
   final contentType=(response.headers.contentType?.mimeType??'application/octet-stream').toLowerCase();
   final extension=contentType=='application/pdf'?'pdf':(contentType=='image/png'?'png':(contentType=='image/jpeg'?'jpg':''));
   if(extension.isEmpty)throw StateError('COMMUNITY_TONTINE_MF_DOCUMENT_PREVIEW_TYPE_INVALID');
   final directory=await getTemporaryDirectory();
   final file=File(directory.path + '/tpay-private-evidence-' + documentId + '.' + extension);
   await file.writeAsBytes(bytes,flush:true);
   final opened=await OpenFilex.open(file.path);
   if(opened.type!=ResultType.done)throw StateError('COMMUNITY_TONTINE_MF_DOCUMENT_OPEN_FAILED');
   if(mounted)setState(()=>_viewedDocumentIds.add(documentId));
  }catch(error){if(mounted)setState(()=>_error=error.toString());}
  finally{if(mounted)setState(()=>_commandBusy=false);}
 }
 Future<void> _reviewDocument(String documentId,String decision)async{
  final onboardingId=(_selectedOnboarding?['id']??'').toString();
  if(!_viewedDocumentIds.contains(documentId)){setState(()=>_error='COMMUNITY_TONTINE_MF_DOCUMENT_MUST_BE_VIEWED');return;}
  final reason=await _reasonDialog(decision=='VERIFIED'?'Valider le justificatif':'Rejeter le justificatif');
  if(reason==null)return;
  setState(()=>_commandBusy=true);
  try{
   await _postJson(_onboardingPath + '/' + Uri.encodeComponent(onboardingId) + '/documents/' + Uri.encodeComponent(documentId) + '/review',{'decision':decision,'reason':reason});
   await _loadOnboardingDetail(onboardingId);
  }catch(error){if(mounted)setState(()=>_error=error.toString());}
  finally{if(mounted)setState(()=>_commandBusy=false);}
 }
 Future<void> _attachContract(String documentId)async{
  final onboardingId=(_selectedOnboarding?['id']??'').toString();
  if(!_uuid.hasMatch(onboardingId)||!_uuid.hasMatch(documentId))return;
  final version=TextEditingController(text:'v1'),signatory=TextEditingController(),signedAt=TextEditingController(text:DateTime.now().toUtc().toIso8601String());
  final values=await showDialog<Map<String,String>>(context:context,builder:(ctx)=>AlertDialog(
   title:const Text('Rattacher le contrat signé'),
   content:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
    TextField(controller:version,decoration:const InputDecoration(labelText:'Version du contrat')),
    TextField(controller:signatory,decoration:const InputDecoration(labelText:'UUID du signataire partenaire')),
    TextField(controller:signedAt,decoration:const InputDecoration(labelText:'Date de signature ISO 8601')),
   ])),
   actions:[
    TextButton(onPressed:()=>Navigator.pop(ctx),child:const Text('Annuler')),
    FilledButton(onPressed:()=>Navigator.pop(ctx,{'contractVersion':version.text.trim(),'partnerSignatoryActorId':signatory.text.trim(),'partnerSignedAt':signedAt.text.trim()}),child:const Text('Rattacher')),
   ],
  ));
  version.dispose();signatory.dispose();signedAt.dispose();
  if(values==null)return;
  if(values['contractVersion']!.isEmpty||!_uuid.hasMatch(values['partnerSignatoryActorId']!)||DateTime.tryParse(values['partnerSignedAt']!)==null){setState(()=>_error='COMMUNITY_TONTINE_MF_CONTRACT_EVIDENCE_INVALID');return;}
  setState(()=>_commandBusy=true);
  try{
   await _postJson(_onboardingPath + '/' + Uri.encodeComponent(onboardingId) + '/contract',{'documentId':documentId,...values});
   await _loadOnboardingDetail(onboardingId);
  }catch(error){if(mounted)setState(()=>_error=error.toString());}
  finally{if(mounted)setState(()=>_commandBusy=false);}
 }
 Future<String?> _reasonDialog(String title)async{
  final controller=TextEditingController();
  final result=await showDialog<String>(context:context,builder:(ctx)=>AlertDialog(title:Text(title),content:TextField(controller:controller,minLines:2,maxLines:4,decoration:const InputDecoration(labelText:'Motif obligatoire')),actions:[
   TextButton(onPressed:()=>Navigator.pop(ctx),child:const Text('Annuler')),
   FilledButton(onPressed:()=>Navigator.pop(ctx,controller.text.trim().isEmpty?null:controller.text.trim()),child:const Text('Confirmer')),
  ]));
  controller.dispose();return result;
 }
 Future<void> _onboardingAction(String action)async{
  final onboardingId=(_selectedOnboarding?['id']??'').toString();
  if(!_uuid.hasMatch(onboardingId))return;
  final needsReason=['approve','reject','suspend','revoke'].contains(action);
  final reason=needsReason?await _reasonDialog('Motif : ' + action):'';
  if(needsReason&&reason==null)return;
  setState(()=>_commandBusy=true);
  try{
   await _postJson(_onboardingPath + '/' + Uri.encodeComponent(onboardingId) + '/' + action,{'reason':reason??''});
   await _load();await _loadOnboardingDetail(onboardingId);
  }catch(error){if(mounted)setState(()=>_error=error.toString());}
  finally{if(mounted)setState(()=>_commandBusy=false);}
 }
 Widget _metric(String label,String value)=>Card(child:Padding(padding:const EdgeInsets.all(14),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
  Text(label.toUpperCase(),style:const TextStyle(fontSize:9,letterSpacing:.8,color:_mfMuted,fontWeight:FontWeight.w800)),
  const SizedBox(height:7),Text(value,style:const TextStyle(fontSize:19,fontWeight:FontWeight.w900,color:_mfGreen)),
 ])));
 @override Widget build(BuildContext context){
  final portfolio=_portfolio;final currency=(portfolio?['currency']??'XOF').toString();
  String metric(String key)=>portfolio?[key]?.toString()??'—';
  return Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
   Container(padding:const EdgeInsets.all(18),decoration:BoxDecoration(gradient:const LinearGradient(colors:[Color(0xff103d35),_mfGreen,Color(0xff43b88c)]),borderRadius:BorderRadius.circular(18)),child:const Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
    Text('MICROFINANCE · PARTENARIATS',style:TextStyle(color:Colors.white70,fontSize:9,letterSpacing:1.1,fontWeight:FontWeight.w800)),
    SizedBox(height:8),Text('Tontines communautaires indépendantes liées',style:TextStyle(color:Colors.white,fontSize:20,fontWeight:FontWeight.w900)),
    SizedBox(height:6),Text('Dossiers, agents et portefeuille autorisé. La communauté conserve sa gouvernance.',style:TextStyle(color:Colors.white70,fontSize:11)),
   ])),
   const SizedBox(height:14),
   const Card(child:Padding(padding:EdgeInsets.all(13),child:Text('Les données visibles dépendent du rôle actif. Les justificatifs restent privés. La microfinance ne reçoit aucun droit de vote communautaire ni accès direct au Ledger.',style:TextStyle(fontSize:11,color:_mfMuted)))),
   TextField(controller:_group,decoration:const InputDecoration(labelText:'UUID du groupe communautaire',prefixIcon:Icon(Icons.groups_outlined))),
   const SizedBox(height:8),
   TextField(controller:_partner,decoration:const InputDecoration(labelText:'UUID de la microfinance partenaire',prefixIcon:Icon(Icons.account_balance_outlined))),
   const SizedBox(height:10),
   FilledButton.icon(onPressed:_loading?null:_load,icon:const Icon(Icons.sync),label:Text(_loading?'Chargement sécurisé…':'Charger les données autorisées')),
   if(_loading)const LinearProgressIndicator(),
   if(_error!=null)Card(color:const Color(0xffffefed),child:Padding(padding:const EdgeInsets.all(12),child:Text(_error!,style:const TextStyle(color:Color(0xffa33327))))),
   if(_portfolioError!=null)Padding(padding:const EdgeInsets.only(top:8),child:Text(_portfolioError!,style:const TextStyle(color:Color(0xffa33327),fontSize:10))),
   if(portfolio!=null)...[
    const SizedBox(height:14),Text('PORTEFEUILLE AUTORISÉ · ' + currency,style:const TextStyle(fontWeight:FontWeight.w900,fontSize:14)),
    const SizedBox(height:8),
    GridView.count(shrinkWrap:true,physics:const NeverScrollableScrollPhysics(),crossAxisCount:2,childAspectRatio:1.8,crossAxisSpacing:8,mainAxisSpacing:8,children:[
     _metric('Membres actifs',metric('activeMembers')),
     _metric('Cotisations dues',metric('dueContributionMinor') + ' ' + currency),
     _metric('Confirmées',metric('confirmedContributionMinor') + ' ' + currency),
     _metric('En attente',metric('pendingContributionMinor') + ' ' + currency),
     _metric('Retards',metric('missedContributionCount')),
     _metric('Décaissements planifiés',metric('scheduledPayoutMinor') + ' ' + currency),
     _metric('Éligibles',metric('eligiblePayoutMinor') + ' ' + currency),
     _metric('Exceptions',metric('unsettledExceptionCount')),
    ]),
   ],
   const SizedBox(height:14),Text('RAPPROCHEMENTS OUVERTS (' + _exceptions.length.toString() + ')',style:const TextStyle(fontWeight:FontWeight.w900,fontSize:13)),
   if(_reconciliationError!=null)Text(_reconciliationError!,style:const TextStyle(color:Color(0xffa33327),fontSize:10)),
   if(_exceptions.isEmpty&&_reconciliationError==null)const Card(child:Padding(padding:EdgeInsets.all(12),child:Text('Aucun écart ouvert pour ce partenaire.',style:TextStyle(color:_mfMuted)))),
   for(final item in _exceptions)Card(child:ListTile(leading:const Icon(Icons.compare_arrows,color:_mfGreen),title:Text((item['external_reference']??item['id']??'Écart').toString()),subtitle:Text((item['state']??'').toString() + ' · attendu ' + (item['expected_minor']??'—').toString() + ' ' + (item['currency']??currency).toString() + ' · observé ' + (item['observed_minor']??'—').toString()))),
   const SizedBox(height:14),
   Card(child:Padding(padding:const EdgeInsets.all(13),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
    const Text('ACCEPTER UNE INVITATION',style:TextStyle(fontWeight:FontWeight.w900)),
    TextField(controller:_acceptInvitationId,decoration:const InputDecoration(labelText:'UUID de l’invitation')),
    TextField(controller:_acceptToken,decoration:const InputDecoration(labelText:'Jeton à usage unique'),obscureText:true),
    TextField(controller:_consentVersion,decoration:const InputDecoration(labelText:'Version du consentement')),
    CheckboxListTile(value:_consentAccepted,onChanged:_commandBusy?null:(value)=>setState(()=>_consentAccepted=value??false),contentPadding:EdgeInsets.zero,title:const Text('Je consens à rejoindre ce partenariat, à l’accès limité aux données nécessaires à mon rôle et à l’audit de mes actions.',style:TextStyle(fontSize:10))),
    FilledButton(onPressed:_commandBusy?null:_acceptInvitation,child:const Text('Accepter et enregistrer le consentement')),
   ]))),
   const SizedBox(height:10),
   Card(child:Padding(padding:const EdgeInsets.all(13),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
    const Text('PROVISIONNER UN AGENT PARTENAIRE',style:TextStyle(fontWeight:FontWeight.w900)),
    TextField(controller:_inviteActorId,decoration:const InputDecoration(labelText:'UUID du sujet invité')),
    DropdownButtonFormField<String>(initialValue:_inviteRole,decoration:const InputDecoration(labelText:'Rôle à attribuer'),items:const [
     DropdownMenuItem(value:'portfolio_manager',child:Text('Gestionnaire de portefeuille')),
     DropdownMenuItem(value:'kyc_officer',child:Text('Agent KYC')),
     DropdownMenuItem(value:'collection_supervisor',child:Text('Superviseur de collecte')),
     DropdownMenuItem(value:'settlement_officer',child:Text('Agent de règlement')),
     DropdownMenuItem(value:'settlement_supervisor',child:Text('Superviseur de règlement')),
     DropdownMenuItem(value:'reconciliation_officer',child:Text('Agent de rapprochement')),
     DropdownMenuItem(value:'risk_officer',child:Text('Agent risque')),
    ],onChanged:_commandBusy?null:(value)=>setState(()=>_inviteRole=value??'kyc_officer')),
    TextField(controller:_inviteExpiry,decoration:const InputDecoration(labelText:'Expiration ISO 8601 UTC')),
    FilledButton(onPressed:_commandBusy?null:_inviteStaff,child:const Text('Créer l’invitation')),
    if(_oneTimeToken!=null)Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
     Text('Invitation : ' + (_oneTimeInvitationId??''),style:const TextStyle(fontSize:11)),
     const Text('Jeton à transmettre une seule fois par un canal sécurisé :',style:TextStyle(fontSize:11)),
     SelectableText(_oneTimeToken!,style:const TextStyle(fontFamily:'monospace')),
     TextButton.icon(onPressed:()async{await Clipboard.setData(ClipboardData(text:_oneTimeToken!));if(mounted)setState(()=>_oneTimeToken=null);},icon:const Icon(Icons.copy),label:const Text('Copier puis masquer')),
    ]),
    TextField(controller:_revokeInvitationId,decoration:const InputDecoration(labelText:'UUID de l’invitation à révoquer')),
    OutlinedButton(onPressed:_commandBusy?null:_revokeInvitation,child:const Text('Révoquer l’invitation')),
    TextField(controller:_revokeAccessId,decoration:const InputDecoration(labelText:'UUID de l’accès agent à révoquer')),
    OutlinedButton(onPressed:_commandBusy?null:_revokeAccess,child:const Text('Révoquer l’accès agent')),
   ]))),
   const SizedBox(height:14),
   Row(children:[
    const Expanded(child:Text('CANDIDATURES ET CONTRATS',style:TextStyle(fontWeight:FontWeight.w900,fontSize:13))),
    OutlinedButton.icon(onPressed:_commandBusy||!_scopeValid?null:_createDraft,icon:const Icon(Icons.add,size:16),label:const Text('Nouveau dossier')),
   ]),
   if(_onboardingError!=null)Padding(padding:const EdgeInsets.only(top:8),child:Text(_onboardingError!,style:const TextStyle(color:Color(0xffa33327),fontSize:10))),
   if(_onboarding.isEmpty&&_onboardingError==null)const Card(child:Padding(padding:EdgeInsets.all(12),child:Text('Aucun dossier contractuel.',style:TextStyle(color:_mfMuted)))),
   for(final item in _onboarding)Card(child:ListTile(leading:const Icon(Icons.assignment_outlined,color:_mfGreen),title:Text((item['legal_name']??'Partenaire').toString()),subtitle:Text((item['registration_number']??'').toString() + ' · ' + (item['country_code']??'').toString() + ' · ' + (item['status']??'').toString()),trailing:const Icon(Icons.chevron_right),onTap:_detailLoading?null:()=>_loadOnboardingDetail((item['id']??'').toString()))),
   if(_detailLoading)const LinearProgressIndicator(),
   if(_selectedOnboarding!=null)Card(child:Padding(padding:const EdgeInsets.all(13),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
    Text((_selectedOnboarding!['legal_name']??'Partenaire').toString() + ' · ' + (_selectedOnboarding!['status']??'').toString(),style:const TextStyle(fontWeight:FontWeight.w900)),
    Text('Version ' + (_selectedOnboarding!['version']??'—').toString() + ' · Contrat lié : ' + ((_selectedOnboarding!['contract_attached']==true||_selectedOnboarding!['contractAttached']==true)?'Oui':'Non'),style:const TextStyle(fontSize:10,color:_mfMuted)),
    const SizedBox(height:8),const Text('Justificatifs privés',style:TextStyle(fontWeight:FontWeight.w800)),
    if(_onboardingDocuments.isEmpty)const Text('Aucun justificatif enregistré.',style:TextStyle(color:_mfMuted)),
    for(final doc in _onboardingDocuments)Padding(padding:const EdgeInsets.symmetric(vertical:5),child:Row(children:[
     Expanded(child:Text((doc['document_type']??'Document').toString(),style:const TextStyle(fontSize:11))),
     Text((doc['review_status']??'PENDING').toString(),style:const TextStyle(fontSize:10,fontWeight:FontWeight.w800,color:_mfGreen)),
     IconButton(tooltip:'Visualiser le justificatif',onPressed:_commandBusy?null:()=>_previewDocument((doc['id']??'').toString()),icon:const Icon(Icons.visibility_outlined,size:18)),
     if(_selectedOnboarding!['status']=='DRAFT'&&doc['document_type']=='CONTRACT_SIGNED'&&_selectedOnboarding!['contract_attached']!=true&&_selectedOnboarding!['contractAttached']!=true)IconButton(tooltip:'Lier le contrat signé',onPressed:_commandBusy?null:()=>_attachContract((doc['id']??'').toString()),icon:const Icon(Icons.link,size:18)),
     if(_selectedOnboarding!['status']=='UNDER_REVIEW'&&doc['review_status']=='PENDING'&&!_viewedDocumentIds.contains((doc['id']??'').toString()))const Text('Ouvrir avant décision',style:TextStyle(fontSize:9,color:_mfMuted)),
     if(_selectedOnboarding!['status']=='UNDER_REVIEW'&&doc['review_status']=='PENDING'&&_viewedDocumentIds.contains((doc['id']??'').toString()))PopupMenuButton<String>(tooltip:'Décision sur le justificatif',onSelected:(decision)=>_reviewDocument((doc['id']??'').toString(),decision),itemBuilder:(context)=>const [PopupMenuItem(value:'VERIFIED',child:Text('Valider')),PopupMenuItem(value:'REJECTED',child:Text('Rejeter'))]),
    ])),
    if(_selectedOnboarding!['status']=='DRAFT')...[
     const Divider(),
     DropdownButtonFormField<String>(initialValue:_documentType,decoration:const InputDecoration(labelText:'Type de justificatif'),items:const [
      DropdownMenuItem(value:'LICENSE',child:Text('Licence / agrément')),
      DropdownMenuItem(value:'REGISTRATION_CERTIFICATE',child:Text('Certificat d’enregistrement')),
      DropdownMenuItem(value:'SIGNATORY_MANDATE',child:Text('Mandat du signataire')),
      DropdownMenuItem(value:'CONTRACT_SIGNED',child:Text('Contrat signé')),
      DropdownMenuItem(value:'TAX_DOCUMENT',child:Text('Document fiscal')),
      DropdownMenuItem(value:'OTHER',child:Text('Autre')),
     ],onChanged:_commandBusy?null:(value)=>setState(()=>_documentType=value??'LICENSE')),
     const SizedBox(height:8),
     Wrap(spacing:8,runSpacing:8,children:[
      OutlinedButton.icon(onPressed:_commandBusy?null:_uploadDocument,icon:const Icon(Icons.upload_file),label:const Text('Téléverser · PDF/JPEG/PNG')),
      FilledButton.icon(onPressed:_commandBusy?null:()=>_onboardingAction('submit'),icon:const Icon(Icons.send),label:const Text('Soumettre le dossier')),
     ]),
    ],
    if(_selectedOnboarding!['status']=='SUBMITTED')FilledButton.icon(onPressed:_commandBusy?null:()=>_onboardingAction('start-review'),icon:const Icon(Icons.fact_check),label:const Text('Démarrer l’examen communautaire')),
    if(_selectedOnboarding!['status']=='UNDER_REVIEW')Wrap(spacing:8,runSpacing:8,children:[
     FilledButton.icon(onPressed:_commandBusy?null:()=>_onboardingAction('approve'),icon:const Icon(Icons.verified),label:const Text('Approuver')),
     OutlinedButton.icon(onPressed:_commandBusy?null:()=>_onboardingAction('reject'),icon:const Icon(Icons.cancel_outlined),label:const Text('Rejeter')),
    ]),
    if(_selectedOnboarding!['status']=='APPROVED')OutlinedButton.icon(onPressed:_commandBusy?null:()=>_onboardingAction('suspend'),icon:const Icon(Icons.pause_circle_outline),label:const Text('Suspendre')),
    if(_selectedOnboarding!['status']=='APPROVED'||_selectedOnboarding!['status']=='SUSPENDED')OutlinedButton.icon(onPressed:_commandBusy?null:()=>_onboardingAction('revoke'),icon:const Icon(Icons.block),label:const Text('Révoquer')),
    if(_commandBusy)const LinearProgressIndicator(),
   ]))),
   const SizedBox(height:12),
   const Card(child:Padding(padding:EdgeInsets.all(13),child:Text('KYC, collectes, paiements et décaissements restent désactivés tant que les contrats opérateur et les preuves Financial Core ne sont pas validés. Aucun écran ne réalise directement une écriture Ledger.',style:TextStyle(fontSize:10,color:_mfMuted)))),
  ]);
 }
}
