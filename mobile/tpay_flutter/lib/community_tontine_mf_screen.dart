import 'dart:convert';
import 'package:flutter/material.dart';
import 'api/tpay_api_client.dart';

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
 bool _loading=false;
 String? _error;
 Map<String,dynamic>? _portfolio;
 List<Map<String,dynamic>> _exceptions=[];
 List<Map<String,dynamic>> _onboarding=[];
 Map<String,dynamic>? _selectedOnboarding;
 List<Map<String,dynamic>> _onboardingDocuments=[];
 bool _detailLoading=false;
 @override void dispose(){_group.dispose();_partner.dispose();super.dispose();}
 Future<Map<String,dynamic>> _get(String path)async{
  final response=await widget.apiClient!.get(path);
  final raw=await response.transform(utf8.decoder).join();
  final decoded=jsonDecode(raw);
  if(response.statusCode<200||response.statusCode>=300){
   var code='COMMUNITY_TONTINE_MF_HTTP_${response.statusCode}';
   if(decoded is Map&&decoded['error'] is Map&&decoded['error']['code'] is String)code=decoded['error']['code'] as String;
   throw StateError(code);
  }
  if(decoded is! Map<String,dynamic>)throw StateError('COMMUNITY_TONTINE_MF_RESPONSE_INVALID');
  return decoded;
 }
 Future<void> _loadOnboardingDetail(String id)async{
  if(widget.apiClient==null)return;
  final group=_group.text.trim(),partner=_partner.text.trim();
  if(!_uuid.hasMatch(group)||!_uuid.hasMatch(partner))return;
  setState((){_detailLoading=true;_selectedOnboarding=null;_onboardingDocuments=[];_error=null;});
  try{
   final path='/v1/community-tontine-mf/groups/${Uri.encodeComponent(group)}/partners/${Uri.encodeComponent(partner)}/onboarding/${Uri.encodeComponent(id)}';
   final body=await _get(path);
   final data=body['data'];
   final onboarding=data is Map?data['onboarding']:null;
   final documents=data is Map?data['documents']:null;
   if(onboarding is! Map)throw StateError('COMMUNITY_TONTINE_MF_ONBOARDING_DETAIL_INVALID');
   if(!mounted)return;
   setState((){
    _selectedOnboarding=Map<String,dynamic>.from(onboarding);
    _onboardingDocuments=documents is List?documents.whereType<Map>().map((e)=>Map<String,dynamic>.from(e)).toList():[];
   });
  }catch(error){if(mounted)setState(()=>_error=error.toString());}
  finally{if(mounted)setState(()=>_detailLoading=false);}
 }
 Future<void> _load()async{
  if(widget.apiClient==null){setState(()=>_error='SESSION_AUTHENTIFIEE_REQUISE');return;}
  final group=_group.text.trim(),partner=_partner.text.trim();
  if(!_uuid.hasMatch(group)||!_uuid.hasMatch(partner)){setState(()=>_error='Identifiants UUID du groupe et du partenaire requis.');return;}
  setState((){_loading=true;_error=null;_portfolio=null;_exceptions=[];_onboarding=[];_selectedOnboarding=null;_onboardingDocuments=[];});
  try{
   final query='?microfinanceId=${Uri.encodeQueryComponent(partner)}';
   final root='/v1/community-tontine-mf/groups/${Uri.encodeComponent(group)}/partners/${Uri.encodeComponent(partner)}';
   final results=await Future.wait([
    _get('/v1/community-tontine-mf/groups/${Uri.encodeComponent(group)}/portfolio$query'),
    _get('/v1/community-tontine-mf/groups/${Uri.encodeComponent(group)}/reconciliation$query'),
    _get('$root/onboarding'),
   ]);
   final data=results[0]['data'];
   final portfolio=data is Map?data['portfolio']:null;
   if(portfolio is! Map)throw StateError('COMMUNITY_TONTINE_MF_PORTFOLIO_INVALID');
   final reconData=results[1]['data'];
   final rawItems=reconData is Map?reconData['items']:null;
   final onboardingData=results[2]['data'];
   final rawOnboarding=onboardingData is Map?onboardingData['items']:null;
   if(!mounted)return;
   setState((){
    _portfolio=Map<String,dynamic>.from(portfolio);
    _exceptions=rawItems is List?rawItems.whereType<Map>().map((e)=>Map<String,dynamic>.from(e)).toList():[];
    _onboarding=rawOnboarding is List?rawOnboarding.whereType<Map>().map((e)=>Map<String,dynamic>.from(e)).toList():[];
   });
  }catch(error){if(mounted)setState(()=>_error=error.toString());}
  finally{if(mounted)setState(()=>_loading=false);}
 }
 Widget _metric(String label,String value)=>Card(child:Padding(padding:const EdgeInsets.all(14),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
  Text(label.toUpperCase(),style:const TextStyle(fontSize:9,letterSpacing:.8,color:_mfMuted,fontWeight:FontWeight.w800)),
  const SizedBox(height:7),Text(value,style:const TextStyle(fontSize:19,fontWeight:FontWeight.w900,color:_mfGreen)),
 ])));
 @override Widget build(BuildContext context){
  final p=_portfolio;
  final currency=(p?['currency']??'XOF').toString();
  String value(String key)=>p?[key]?.toString()??'—';
  return Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
   Container(padding:const EdgeInsets.all(18),decoration:BoxDecoration(
    gradient:const LinearGradient(colors:[Color(0xff103d35),_mfGreen,Color(0xff43b88c)]),
    borderRadius:BorderRadius.circular(18)),
    child:const Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
     Text('MICROFINANCE · PARTENARIATS',style:TextStyle(color:Colors.white70,fontSize:9,letterSpacing:1.1,fontWeight:FontWeight.w800)),
     SizedBox(height:8),Text('Tontines communautaires indépendantes liées',style:TextStyle(color:Colors.white,fontSize:20,fontWeight:FontWeight.w900)),
     SizedBox(height:6),Text('Portefeuille financier du partenaire choisi par les membres.',style:TextStyle(color:Colors.white70,fontSize:11)),
    ])),
   const SizedBox(height:14),
   const Card(child:Padding(padding:EdgeInsets.all(13),child:Text('La communauté conserve la gouvernance, les votes, l’admission et la rotation. La microfinance ne voit que son portefeuille autorisé.',style:TextStyle(fontSize:11,color:_mfMuted)))),
   TextField(controller:_group,decoration:const InputDecoration(labelText:'UUID du groupe communautaire',prefixIcon:Icon(Icons.groups_outlined))),
   const SizedBox(height:8),
   TextField(controller:_partner,decoration:const InputDecoration(labelText:'UUID de la microfinance partenaire',prefixIcon:Icon(Icons.account_balance_outlined))),
   const SizedBox(height:10),
   FilledButton.icon(onPressed:_loading?null:_load,icon:const Icon(Icons.sync),label:Text(_loading?'Chargement sécurisé…':'Charger le portefeuille')),
   if(_loading)const LinearProgressIndicator(),
   if(_error!=null)Card(color:const Color(0xffffefed),child:Padding(padding:const EdgeInsets.all(12),child:Text(_error!,style:const TextStyle(color:Color(0xffa33327))))),
   if(p!=null)...[
    const SizedBox(height:14),Text('PORTEFEUILLE AUTORISÉ · $currency',style:const TextStyle(fontWeight:FontWeight.w900,fontSize:14)),
    const SizedBox(height:8),
    GridView.count(shrinkWrap:true,physics:const NeverScrollableScrollPhysics(),crossAxisCount:2,childAspectRatio:1.8,crossAxisSpacing:8,mainAxisSpacing:8,children:[
     _metric('Membres actifs',value('activeMembers')),
     _metric('Cotisations dues','${value('dueContributionMinor')} $currency'),
     _metric('Confirmées','${value('confirmedContributionMinor')} $currency'),
     _metric('En attente','${value('pendingContributionMinor')} $currency'),
     _metric('Retards',value('missedContributionCount')),
     _metric('Décaissements planifiés','${value('scheduledPayoutMinor')} $currency'),
     _metric('Éligibles','${value('eligiblePayoutMinor')} $currency'),
     _metric('Exceptions',value('unsettledExceptionCount')),
    ]),
    const SizedBox(height:14),Text('CANDIDATURES ET CONTRATS (${_onboarding.length})',style:const TextStyle(fontWeight:FontWeight.w900,fontSize:13)),
    if(_onboarding.isEmpty)const Card(child:Padding(padding:EdgeInsets.all(12),child:Text('Aucun dossier contractuel pour ce partenaire.',style:TextStyle(color:_mfMuted)))),
    for(final item in _onboarding)Card(child:ListTile(
     leading:const Icon(Icons.assignment_outlined,color:_mfGreen),
     title:Text((item['legal_name']??'Partenaire').toString()),
     subtitle:Text('${item['registration_number']} · ${item['country_code']} · ${item['status']}'),
     trailing:const Icon(Icons.chevron_right),
     onTap:_detailLoading?null:()=>_loadOnboardingDetail((item['id']??'').toString()),
    )),
    if(_detailLoading)const LinearProgressIndicator(),
    if(_selectedOnboarding!=null)Card(child:Padding(padding:const EdgeInsets.all(13),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
     Text('${_selectedOnboarding!['legal_name']} · ${_selectedOnboarding!['status']}',style:const TextStyle(fontWeight:FontWeight.w900)),
     const SizedBox(height:8),const Text('Justificatifs',style:TextStyle(fontWeight:FontWeight.w800)),
     if(_onboardingDocuments.isEmpty)const Text('Aucun justificatif enregistré.',style:TextStyle(color:_mfMuted)),
     for(final doc in _onboardingDocuments)Padding(padding:const EdgeInsets.symmetric(vertical:5),child:Row(children:[
      Expanded(child:Text((doc['document_type']??'Document').toString(),style:const TextStyle(fontSize:11))),
      Text((doc['review_status']??'PENDING').toString(),style:const TextStyle(fontSize:10,fontWeight:FontWeight.w800,color:_mfGreen)),
     ])),
    ]))),
    const SizedBox(height:14),Text('RAPPROCHEMENTS OUVERTS (${_exceptions.length})',style:const TextStyle(fontWeight:FontWeight.w900,fontSize:13)),
    if(_exceptions.isEmpty)const Card(child:Padding(padding:EdgeInsets.all(12),child:Text('Aucun écart ouvert pour ce partenaire.',style:TextStyle(color:_mfMuted)))),
    for(final item in _exceptions)Card(child:ListTile(
     leading:const Icon(Icons.compare_arrows,color:_mfGreen),
     title:Text((item['external_reference']??item['id']??'Écart').toString()),
     subtitle:Text('${item['state']} · attendu ${item['expected_minor']} ${item['currency']} · observé ${item['observed_minor']} ${item['currency']}'),
    )),
   ],
   const SizedBox(height:12),
   const Card(child:Padding(padding:EdgeInsets.all(13),child:Text('Parcours livré ici : consultation sécurisée du portefeuille et des rapprochements. Collecte, KYC, décaissement, callbacks opérateur et écritures financières restent indisponibles tant que les routes de commande et preuves Financial Core ne sont pas intégrées.',style:TextStyle(fontSize:10,color:_mfMuted)))),
  ]);
 }
}
