import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'api/tpay_api_client.dart';
import 'api/pending_idempotency_keys.dart';

const _btpGreen=Color(0xff0f8f68);
const _btpMuted=Color(0xff718078);

class ConstructionScreen extends StatefulWidget {
  const ConstructionScreen({super.key,this.apiClient});
  final TPayApiClient? apiClient;
  @override
  State<ConstructionScreen> createState()=>_ConstructionScreenState();
}

class _ConstructionScreenState extends State<ConstructionScreen> {
  Map<String,dynamic>? _metrics;
  List<Map<String,dynamic>> _projects=[];
  List<Map<String,dynamic>> _sites=[];
  List<Map<String,dynamic>> _tasks=[];
  final List<Map<String,dynamic>> _events=[];
  final _instruction=TextEditingController();
  late final PendingIdempotencyKeys _pendingKeys=PendingIdempotencyKeys(_newIdempotencyKey);
  StreamSubscription<Map<String,dynamic>>? _stream;
  bool _loading=false;
  bool _commandBusy=false;
  String _streamState='Connexion au flux';
  String? _error;
  String? _commandResult;
  DateTime? _updatedAt;
  bool _clientPortalMode=false;
  bool _clientLoading=false;
  bool _clientSending=false;
  List<Map<String,dynamic>> _clientProjects=[];
  Map<String,dynamic>? _clientDetail;
  final _clientSubject=TextEditingController();
  final _clientMessage=TextEditingController();
  String _clientRequestType='observation';
  String? _clientError;
  String? _clientNotice;

  @override
  void initState(){super.initState();if(widget.apiClient!=null){_load();_startStream();}}
  @override
  void dispose(){_stream?.cancel();_instruction.dispose();_clientSubject.dispose();_clientMessage.dispose();super.dispose();}

  Future<Map<String,dynamic>> _read(String path) async {
    final response=await widget.apiClient!.get(path);
    final raw=await response.transform(utf8.decoder).join();
    final body=jsonDecode(raw) as Map<String,dynamic>;
    if(response.statusCode<200||response.statusCode>=300){
      final error=body['error'];
      final code=error is Map?(error['code']??'BTP_HTTP_${response.statusCode}'):'BTP_HTTP_${response.statusCode}';
      throw StateError(code.toString());
    }
    final data=body['data'];
    return data is Map<String,dynamic>?data:<String,dynamic>{};
  }

  List<Map<String,dynamic>> _items(Map<String,dynamic> data){
    final raw=data['items'];
    if(raw is! List)return <Map<String,dynamic>>[];
    return raw.whereType<Map>().map((item)=>Map<String,dynamic>.from(item)).toList();
  }

  Future<void> _load() async {
    if(widget.apiClient==null)return;
    if(mounted)setState(()=>_loading=true);
    try{
      final failures=<String>[];
      Future<Map<String,dynamic>?> safeRead(String path) async {
        try{return await _read(path);}catch(error){failures.add(error.toString());return null;}
      }
      final results=await Future.wait<Map<String,dynamic>?>([
        safeRead('/v1/construction/dashboard'),
        safeRead('/v1/construction/projects'),
        safeRead('/v1/construction/sites'),
        safeRead('/v1/construction/tasks'),
      ]);
      if(!mounted)return;
      final dashboard=results[0];
      final metrics=dashboard?['metrics'];
      setState((){
        _metrics=metrics is Map?Map<String,dynamic>.from(metrics):null;
        _projects=results[1]==null?<Map<String,dynamic>>[]:_items(results[1]!);
        _sites=results[2]==null?<Map<String,dynamic>>[]:_items(results[2]!);
        _tasks=results[3]==null?<Map<String,dynamic>>[]:_items(results[3]!);
        _updatedAt=DateTime.now();
        _error=failures.isEmpty?null:'Certaines vues sont indisponibles selon les permissions du rôle : ${failures.join(' · ')}';
      });
    }catch(error){if(mounted)setState(()=>_error=error.toString());}
    finally{if(mounted)setState(()=>_loading=false);}
  }

  void _startStream(){
    final client=widget.apiClient;if(client==null)return;
    _stream=client.streamEvents('/v1/construction/events/stream').listen((message){
      if(!mounted)return;
      if(message['kind']=='connected'){
        setState(()=>_streamState='Flux en direct');
      }else if(message['kind']=='reconnecting'){
        setState(()=>_streamState='Reconnexion…');
      }else if(message['kind']=='resync_required'){
        setState(()=>_streamState='Resynchronisation');_load();
      }else if(message['kind']=='event'&&message['event'] is Map){
        final event=Map<String,dynamic>.from(message['event'] as Map);
        setState((){
          _streamState='Flux en direct';_events.insert(0,event);
          if(_events.length>8)_events.removeLast();
        });
        _load();
      }
    },onError:(Object error){if(mounted)setState(()=>_streamState='Flux indisponible');});
  }

  Future<void> _loadClientPortal() async {
    final api=widget.apiClient;if(api==null)return;
    setState(()=>_clientLoading=true);_clientError=null;
    try{
      final data=await _read('/v1/construction/client/portal');
      final raw=data['items'];
      final items=raw is List?raw.whereType<Map>().map((item)=>Map<String,dynamic>.from(item)).toList():<Map<String,dynamic>>[];
      if(mounted)setState(()=>_clientProjects=items);
    }catch(error){if(mounted)setState(()=>_clientError=error.toString());}
    finally{if(mounted)setState(()=>_clientLoading=false);}
  }

  Future<void> _openClientProject(String projectId) async {
    final api=widget.apiClient;if(api==null)return;
    setState(()=>_clientLoading=true);_clientError=null;_clientDetail=null;
    try{
      final data=await _read('/v1/construction/client/projects/$projectId');
      if(mounted)setState(()=>_clientDetail=data);
    }catch(error){if(mounted)setState(()=>_clientError=error.toString());}
    finally{if(mounted)setState(()=>_clientLoading=false);}
  }

  Future<void> _sendClientRequest() async {
    final api=widget.apiClient;final detail=_clientDetail;
    final project=detail?['project'];
    if(api==null||project is! Map||_clientSubject.text.trim().isEmpty||_clientMessage.text.trim().isEmpty||_clientSending)return;
    final projectId=(project['id']??'').toString();
    final path='/v1/construction/client/projects/$projectId/requests';
    final payload=<String,dynamic>{'requestType':_clientRequestType,'subject':_clientSubject.text.trim(),'message':_clientMessage.text.trim()};
    setState(()=>_clientSending=true);_clientError=null;_clientNotice=null;
    try{
      final key=_pendingKeys.forCommand(path,payload);
      final response=await api.post(path,payload,key);
      final raw=await response.transform(utf8.decoder).join();
      final body=jsonDecode(raw) as Map<String,dynamic>;
      if(response.statusCode<200||response.statusCode>=300){
        final error=body['error'];final code=error is Map?(error['code']??'BTP_CLIENT_REQUEST_HTTP_${response.statusCode}'):'BTP_CLIENT_REQUEST_HTTP_${response.statusCode}';
        throw StateError(code.toString());
      }
      _pendingKeys.complete(path,payload);
      if(mounted)setState(()=>_clientNotice='Votre demande a été transmise à l’équipe du chantier.');
      _clientSubject.clear();_clientMessage.clear();
    }catch(error){if(mounted)setState(()=>_clientError=error.toString());}
    finally{if(mounted)setState(()=>_clientSending=false);}
  }

  Widget _buildClientPortal(){
    final detail=_clientDetail;
    final project=detail?['project'];
    final progress=detail?['progress'];
    final media=detail?['media'];
    return SafeArea(child:ListView(padding:const EdgeInsets.fromLTRB(16,12,16,28),children:[
      Container(padding:const EdgeInsets.all(20),decoration:BoxDecoration(gradient:const LinearGradient(colors:[Color(0xff073f32),_btpGreen,Color(0xff48b58c)]),borderRadius:BorderRadius.circular(18)),child:const Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
        Text('CONSTRUCTION OS · ESPACE CLIENT',style:TextStyle(fontSize:9,letterSpacing:1.2,color:Colors.white70,fontWeight:FontWeight.w800)),
        SizedBox(height:12),Text('Votre chantier.\nEn toute transparence.',style:TextStyle(fontSize:23,height:1.12,color:Colors.white,fontWeight:FontWeight.w900)),
        SizedBox(height:7),Text('Avancement publié, étapes, médias et demandes à votre équipe.',style:TextStyle(fontSize:10,color:Colors.white70)),
      ])),
      const SizedBox(height:12),
      Row(children:[
        Expanded(child:Text(detail==null?'MES CHANTIERS':(project is Map?(project['name']??'Détail du chantier').toString():'Détail du chantier'),style:const TextStyle(fontSize:11,color:_btpGreen,fontWeight:FontWeight.w800))),
        TextButton(onPressed:()=>setState(()=>_clientPortalMode=false),child:const Text('Espace professionnel')),
        if(detail!=null)IconButton(onPressed:()=>setState(()=>_clientDetail=null),icon:const Icon(Icons.arrow_back),tooltip:'Mes chantiers')
        else IconButton(onPressed:_clientLoading?null:_loadClientPortal,icon:const Icon(Icons.refresh)),
      ]),
      if(_clientError!=null)_notice('Opération interrompue',_clientError!,error:true),
      if(_clientLoading)const Padding(padding:EdgeInsets.all(20),child:Center(child:CircularProgressIndicator())),
      if(detail==null&&!_clientLoading)...[
        if(_clientProjects.isEmpty&&!_clientLoading)_empty('Aucun chantier attribué à cette identité client. Contactez l’entreprise pour obtenir un accès nominatif.'),
        ..._clientProjects.map((item)=>Card(child:InkWell(onTap:()=>_openClientProject((item['id']??'').toString()),child:Padding(padding:const EdgeInsets.all(14),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
          Row(children:[Expanded(child:Text((item['code']??'').toString(),style:const TextStyle(fontSize:9,color:_btpGreen,fontWeight:FontWeight.w800))),_statusChip((item['status']??'').toString())]),
          const SizedBox(height:7),Text((item['name']??'Projet').toString(),style:const TextStyle(fontSize:14,fontWeight:FontWeight.w800)),
          const SizedBox(height:9),ClipRRect(borderRadius:BorderRadius.circular(10),child:LinearProgressIndicator(value:item['progress_percent']==null?0:(double.tryParse(item['progress_percent'].toString())??0)/100,minHeight:7,backgroundColor:const Color(0xffe7eee9),color:_btpGreen)),
          const SizedBox(height:7),Text(item['progress_percent']==null?'Aucun avancement publié':'${item['progress_percent']} % · ${item['published_update_count']??0} mise(s) à jour · ${item['published_media_count']??0} média(s)',style:const TextStyle(fontSize:9,color:_btpMuted)),
        ]))))),
      ],
      if(detail!=null&&project is Map)...[
        Card(child:Padding(padding:const EdgeInsets.all(14),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
          Text((project['code']??'').toString(),style:const TextStyle(fontSize:9,color:_btpGreen,fontWeight:FontWeight.w800)),
          Text((project['name']??'Chantier').toString(),style:const TextStyle(fontSize:17,fontWeight:FontWeight.w900)),
          Text((project['site_address']??'Adresse non communiquée').toString(),style:const TextStyle(fontSize:10,color:_btpMuted)),
        ]))),
        _section('JOURNAL DE PROGRESSION','Étapes publiées',progress is List?progress.length:0),
        if(progress is List) ...progress.whereType<Map>().map((item)=>Card(child:ListTile(
          leading:const CircleAvatar(backgroundColor:Color(0xffe8f5ee),child:Icon(Icons.task_alt,color:_btpGreen)),
          title:Text((item['title']??'Étape').toString(),style:const TextStyle(fontSize:11,fontWeight:FontWeight.w800)),
          subtitle:Text('${item['summary']??''}\n${item['progress_percent']??0} % · ${item['published_at']??''}',style:const TextStyle(fontSize:9,color:_btpMuted)),
        ))),
        _section('PHOTOS · VIDÉOS · 3D','Médias publiés',media is List?media.length:0),
        if(media is List&&media.isEmpty)_empty('Aucun média publié pour le moment.'),
        if(media is List) ...media.whereType<Map>().map((item)=>ListTile(
          leading:(item['media_type']=='photo'&&['image/jpeg','image/png','image/webp'].contains(item['detected_mime_type'])&&widget.apiClient!=null&&int.tryParse((item['byte_size']??'0').toString())!=null&&int.parse((item['byte_size']??'0').toString())<=12582912)?_ClientPrivateImagePreview(api:widget.apiClient!,mediaId:(item['id']??'').toString(),expectedBytes:int.parse((item['byte_size']??'0').toString())):Icon(item['media_type']=='video'?Icons.play_circle_outline:item['media_type']=='model_3d'?Icons.view_in_ar:Icons.image,color:_btpGreen),
          title:Text((item['title']??'Média').toString(),style:const TextStyle(fontSize:11,fontWeight:FontWeight.w800)),
          subtitle:Text((item['caption']??item['detected_mime_type']??'').toString(),style:const TextStyle(fontSize:9,color:_btpMuted)),
        )),
        Card(child:Padding(padding:const EdgeInsets.all(14),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
          const Text('CONTACT CHANTIER · OBSERVATION',style:TextStyle(fontSize:9,color:_btpGreen,fontWeight:FontWeight.w800)),
          if(_clientNotice!=null)Padding(padding:const EdgeInsets.symmetric(vertical:8),child:Text(_clientNotice!,style:const TextStyle(fontSize:10,color:_btpGreen))),
          DropdownButtonFormField<String>(initialValue:_clientRequestType,decoration:const InputDecoration(labelText:'Type de demande'),items:const [
            DropdownMenuItem(value:'observation',child:Text('Observation')),DropdownMenuItem(value:'question',child:Text('Question')),DropdownMenuItem(value:'change_request',child:Text('Demande de modification')),DropdownMenuItem(value:'reservation',child:Text('Réserve de réception'))
          ],onChanged:(value)=>setState(()=>_clientRequestType=value??'observation')),
          const SizedBox(height:8),TextField(controller:_clientSubject,decoration:const InputDecoration(labelText:'Objet',border:OutlineInputBorder())),
          const SizedBox(height:8),TextField(controller:_clientMessage,minLines:3,maxLines:5,decoration:const InputDecoration(labelText:'Message',border:OutlineInputBorder())),
          const SizedBox(height:8),SizedBox(width:double.infinity,child:FilledButton(onPressed:_clientSending?null:_sendClientRequest,child:Text(_clientSending?'Envoi…':'Transmettre la demande'))),
        ]))),
      ],
      const SizedBox(height:10),const Text('Seuls les projets attribués et les contenus explicitement publiés sont affichés. Les données internes de l’entreprise ne sont pas exposées.',style:TextStyle(fontSize:9,color:_btpMuted)),
    ]));
  }

  String _newIdempotencyKey()=> 'btp-${DateTime.now().microsecondsSinceEpoch}-${Random.secure().nextInt(1<<32)}';

  Future<void> _submitCommand() async {
    final instruction=_instruction.text.trim();
    if(widget.apiClient==null||instruction.isEmpty||_commandBusy)return;
    setState(()=>_commandBusy=true);
    try{
      const path='/v1/construction/commands';
      final payload=<String,dynamic>{'instruction':instruction};
      final key=_pendingKeys.forCommand(path,payload);
      final response=await widget.apiClient!.post(path,payload,key);
      final raw=await response.transform(utf8.decoder).join();
      final body=jsonDecode(raw) as Map<String,dynamic>;
      if(response.statusCode<200||response.statusCode>=300){
        final error=body['error'];
        final code=error is Map?(error['code']??'BTP_COMMAND_HTTP_${response.statusCode}'):'BTP_COMMAND_HTTP_${response.statusCode}';
        throw StateError(code.toString());
      }
      _pendingKeys.complete(path,payload);
      if(!mounted)return;
      final data=body['data'];
      setState((){
        _commandResult=data is Map?(data['status']??'Commande reçue').toString():'Commande reçue';
        _instruction.clear();_error=null;
      });
      await _load();
    }catch(error){if(mounted)setState(()=>_error=error.toString());}
    finally{if(mounted)setState(()=>_commandBusy=false);}
  }

  String _status(String? value){
    const labels={
      'draft':'Brouillon','active':'Actif','paused':'En pause','completed':'Terminé','archived':'Archivé',
      'todo':'À faire','in_progress':'En cours','blocked':'Bloqué','done':'Terminé','cancelled':'Annulé'
    };
    return labels[value]??value??'—';
  }
  int? _number(String key)=>_metrics==null?null:int.tryParse((_metrics?[key]??0).toString());

  @override
  Widget build(BuildContext context){
    final api=widget.apiClient;
    if(_clientPortalMode)return _buildClientPortal();
    return SafeArea(child:ListView(padding:const EdgeInsets.fromLTRB(16,12,16,28),children:[
      Container(
        padding:const EdgeInsets.all(20),
        decoration:BoxDecoration(
          gradient:const LinearGradient(colors:[Color(0xff084d3a),_btpGreen,Color(0xff35a982)],begin:Alignment.topLeft,end:Alignment.bottomRight),
          borderRadius:BorderRadius.circular(18),
          boxShadow:const [BoxShadow(color:Color(0x330b674d),blurRadius:20,offset:Offset(0,10))],
        ),
        child:Row(children:[
          const Expanded(child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
            Text('CONSTRUCTION OS · BTP',style:TextStyle(fontSize:9,letterSpacing:1.3,color:Colors.white70,fontWeight:FontWeight.w800)),
            SizedBox(height:12),
            Text('Vos chantiers.\nMaîtrisés en temps réel.',style:TextStyle(fontSize:24,height:1.12,fontWeight:FontWeight.w900,color:Colors.white)),
            SizedBox(height:8),
            Text('Projets, exécution terrain et commandes IA gouvernées.',style:TextStyle(fontSize:10,color:Colors.white70)),
          ])),
          const SizedBox(width:10),
          Container(width:66,height:66,decoration:BoxDecoration(color:Colors.white.withValues(alpha:.14),borderRadius:BorderRadius.circular(18),border:Border.all(color:Colors.white54)),alignment:Alignment.center,child:const Text('BTP',style:TextStyle(fontSize:20,fontWeight:FontWeight.w900,color:Colors.white))),
        ]),
      ),
      const SizedBox(height:14),
      if(api==null)_notice('Session sécurisée requise','Connectez-vous à une organisation Construction. Aucune donnée fictive n’est affichée.')
      else ...[
        Row(children:[
          const Expanded(child:Text('TABLEAU DE BORD',style:TextStyle(fontSize:10,letterSpacing:1.1,color:_btpGreen,fontWeight:FontWeight.w800))),
          TextButton.icon(onPressed:(){setState(()=>_clientPortalMode=true);_loadClientPortal();},icon:const Icon(Icons.person_outline,size:15),label:const Text('Espace client',style:TextStyle(fontSize:9))),
          Container(padding:const EdgeInsets.symmetric(horizontal:9,vertical:6),decoration:BoxDecoration(color:_streamState=='Flux en direct'?const Color(0xffe4f5ed):const Color(0xfff1f3f2),borderRadius:BorderRadius.circular(20)),child:Text(_streamState,style:const TextStyle(fontSize:9,fontWeight:FontWeight.w700))),
          IconButton(onPressed:_loading?null:_load,icon:const Icon(Icons.refresh),tooltip:'Actualiser'),
        ]),
        if(_error!=null)_notice('Opération interrompue',_error!,error:true),
        if(_updatedAt!=null)Padding(padding:const EdgeInsets.only(bottom:8),child:Text('Actualisé à ${TimeOfDay.fromDateTime(_updatedAt!).format(context)}',style:const TextStyle(fontSize:9,color:_btpMuted))),
        GridView.count(crossAxisCount:2,shrinkWrap:true,physics:const NeverScrollableScrollPhysics(),mainAxisSpacing:8,crossAxisSpacing:8,childAspectRatio:1.75,children:[
          _metric('Projets',_number('project_count'),_metrics==null?'Indicateur non autorisé':'${_number('active_project_count')??0} actifs'),
          _metric('Chantiers',_number('site_count'),_metrics==null?'Indicateur non autorisé':'${_number('active_site_count')??0} actifs'),
          _metric('Tâches en cours',_number('in_progress_task_count'),_metrics==null?'Indicateur non autorisé':'${_number('blocked_task_count')??0} bloquées'),
          _metric('Journaux · 7 jours',_number('diary_last_7_days'),_metrics==null?'Indicateur non autorisé':'Écritures confirmées'),
        ]),
        const SizedBox(height:12),
        Card(child:Padding(padding:const EdgeInsets.all(14),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
          const Text('ASSISTANT MÉTIER · IA GOUVERNÉE',style:TextStyle(fontSize:9,letterSpacing:1.1,color:_btpGreen,fontWeight:FontWeight.w800)),
          const SizedBox(height:7),
          const Text('Décrire une action en français',style:TextStyle(fontSize:15,fontWeight:FontWeight.w800)),
          const SizedBox(height:6),
          const Text('Les permissions, champs autorisés et approbations restent contrôlés côté serveur.',style:TextStyle(fontSize:10,color:_btpMuted)),
          const SizedBox(height:10),
          TextField(controller:_instruction,minLines:2,maxLines:4,maxLength:4000,onChanged:(_)=>setState((){}),decoration:const InputDecoration(hintText:'Ex. Crée le projet de réhabilitation du bâtiment A…',border:OutlineInputBorder(),isDense:true)),
          const SizedBox(height:8),
          SizedBox(width:double.infinity,child:FilledButton.icon(onPressed:_commandBusy||_instruction.text.trim().isEmpty?null:_submitCommand,icon:const Icon(Icons.auto_awesome,size:16),label:Text(_commandBusy?'Traitement…':'Préparer la commande'))),
          if(_commandResult!=null)Padding(padding:const EdgeInsets.only(top:8),child:Text(_commandResult!,style:const TextStyle(fontSize:10,color:_btpGreen))),
        ]))),
        const SizedBox(height:12),
        _section('PORTEFEUILLE','Projets récents',_projects.length),
        if(_projects.isEmpty)_empty('Aucun projet visible avec les permissions actuelles.')
        else ..._projects.take(8).map(_projectTile),
        const SizedBox(height:12),
        _section('TERRAIN','Chantiers',_sites.length),
        if(_sites.isEmpty)_empty('Aucun chantier visible avec les permissions actuelles.')
        else ..._sites.take(8).map((site)=>ListTile(
          contentPadding:EdgeInsets.zero,
          leading:const CircleAvatar(backgroundColor:Color(0xffe8f5ee),child:Icon(Icons.construction,color:_btpGreen,size:18)),
          title:Text((site['name']??'Chantier').toString(),style:const TextStyle(fontSize:11,fontWeight:FontWeight.w700)),
          subtitle:Text((site['code']??'—').toString(),style:const TextStyle(fontSize:9,color:_btpMuted)),
          trailing:_statusChip((site['status']??'').toString()),
        )),
        const SizedBox(height:12),
        _section('EXÉCUTION','Tâches récentes',_tasks.length),
        if(_tasks.isEmpty)_empty('Aucune tâche visible avec les permissions actuelles.')
        else ..._tasks.take(8).map((task)=>ListTile(
          contentPadding:EdgeInsets.zero,
          leading:const CircleAvatar(backgroundColor:Color(0xffe8f5ee),child:Icon(Icons.task_alt,color:_btpGreen,size:18)),
          title:Text((task['title']??'Tâche').toString(),style:const TextStyle(fontSize:11,fontWeight:FontWeight.w700)),
          subtitle:Text('${task['priority']??'—'} · ${task['due_date']??'Sans échéance'}',style:const TextStyle(fontSize:9,color:_btpMuted)),
          trailing:_statusChip((task['status']??'').toString()),
        )),
        const SizedBox(height:12),
        _section('ÉVÉNEMENTS MÉTIER','Activité en direct',_events.length),
        if(_events.isEmpty)_empty('Les événements confirmés apparaîtront ici lorsque le flux sera actif.')
        else ..._events.map((event)=>ListTile(
          contentPadding:EdgeInsets.zero,
          leading:const Icon(Icons.bolt,color:_btpGreen),
          title:Text((event['type']??'Événement').toString(),style:const TextStyle(fontSize:10,fontWeight:FontWeight.w700)),
          subtitle:Text((event['occurredAt']??'').toString(),style:const TextStyle(fontSize:9,color:_btpMuted)),
        )),
      ],
    ]));
  }

  Widget _metric(String title,int? value,String note)=>Card(child:Padding(padding:const EdgeInsets.all(12),child:Column(crossAxisAlignment:CrossAxisAlignment.start,mainAxisAlignment:MainAxisAlignment.center,children:[
    Text(title,style:const TextStyle(fontSize:10,color:_btpMuted)),
    const SizedBox(height:5),
    Text(_loading?'…':(value?.toString()??'—'),style:const TextStyle(fontSize:23,fontWeight:FontWeight.w900,color:Color(0xff18382c))),
    Text(note,style:const TextStyle(fontSize:9,color:_btpMuted),maxLines:1,overflow:TextOverflow.ellipsis),
  ])));

  Widget _section(String eyebrow,String title,int count)=>Padding(padding:const EdgeInsets.only(bottom:8),child:Row(children:[
    Expanded(child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
      Text(eyebrow,style:const TextStyle(fontSize:9,letterSpacing:1.1,color:_btpGreen,fontWeight:FontWeight.w800)),
      const SizedBox(height:3),
      Text(title,style:const TextStyle(fontSize:15,fontWeight:FontWeight.w800)),
    ])),
    Text(count.toString(),style:const TextStyle(fontSize:10,color:_btpMuted)),
  ]));

  Widget _projectTile(Map<String,dynamic> project)=>Card(child:ListTile(
    contentPadding:const EdgeInsets.symmetric(horizontal:12,vertical:3),
    leading:const CircleAvatar(backgroundColor:Color(0xffe8f5ee),child:Icon(Icons.apartment,color:_btpGreen,size:18)),
    title:Text((project['name']??'Projet').toString(),style:const TextStyle(fontSize:11,fontWeight:FontWeight.w800)),
    subtitle:Text('${project['code']??'—'} · ${project['currency']??''}',style:const TextStyle(fontSize:9,color:_btpMuted)),
    trailing:_statusChip((project['status']??'').toString()),
  ));

  Widget _statusChip(String status)=>Container(
    padding:const EdgeInsets.symmetric(horizontal:7,vertical:5),
    decoration:BoxDecoration(color:status=='blocked'?const Color(0xfffff3df):const Color(0xffe8f5ee),borderRadius:BorderRadius.circular(7)),
    child:Text(_status(status),style:const TextStyle(fontSize:8,fontWeight:FontWeight.w700,color:_btpGreen)),
  );

  Widget _empty(String text)=>Padding(padding:const EdgeInsets.symmetric(vertical:14),child:Text(text,style:const TextStyle(fontSize:10,color:_btpMuted)));

  Widget _notice(String title,String message,{bool error=false})=>Container(
    padding:const EdgeInsets.all(12),
    decoration:BoxDecoration(color:error?const Color(0xfffff0ee):const Color(0xfffff8e8),border:Border.all(color:error?const Color(0xffefcfca):const Color(0xfff0e1bb)),borderRadius:BorderRadius.circular(10)),
    child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
      Text(title,style:TextStyle(fontSize:10,fontWeight:FontWeight.w800,color:error?const Color(0xff9a3f34):const Color(0xff795f26))),
      const SizedBox(height:4),
      Text(message,style:TextStyle(fontSize:10,color:error?const Color(0xff9a3f34):const Color(0xff795f26))),
    ]),
  );
}
class _ClientPrivateImagePreview extends StatefulWidget {
  const _ClientPrivateImagePreview({required this.api,required this.mediaId,required this.expectedBytes});
  final TPayApiClient api;
  final String mediaId;
  final int expectedBytes;
  @override
  State<_ClientPrivateImagePreview> createState()=>_ClientPrivateImagePreviewState();
}

class _ClientPrivateImagePreviewState extends State<_ClientPrivateImagePreview> {
  late Future<Uint8List> _bytes;
  @override
  void initState(){super.initState();_load();}
  @override
  void didUpdateWidget(covariant _ClientPrivateImagePreview oldWidget){super.didUpdateWidget(oldWidget);if(oldWidget.api!=widget.api||oldWidget.mediaId!=widget.mediaId||oldWidget.expectedBytes!=widget.expectedBytes)_load();}
  void _load(){_bytes=widget.api.getPrivateImage(widget.mediaId,expectedBytes:widget.expectedBytes);}
  @override
  Widget build(BuildContext context)=>SizedBox(width:52,height:52,child:ClipRRect(borderRadius:BorderRadius.circular(8),child:FutureBuilder<Uint8List>(
    future:_bytes,
    builder:(context,snapshot){
      if(snapshot.hasData)return Image.memory(snapshot.data!,fit:BoxFit.cover,errorBuilder:(_,__,___)=>const ColoredBox(color:Color(0xffe8f5ee),child:Icon(Icons.broken_image,color:_btpGreen)));
      if(snapshot.hasError)return const ColoredBox(color:Color(0xfff1f3f2),child:Icon(Icons.lock_outline,color:_btpMuted));
      return const ColoredBox(color:Color(0xffedf3ef),child:Center(child:SizedBox(width:16,height:16,child:CircularProgressIndicator(strokeWidth:2))));
    },
  )));
}
