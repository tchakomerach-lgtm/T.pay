import 'dart:convert';import 'dart:io';import 'dart:typed_data';
class TPayApiClient{
 TPayApiClient({required String baseUrl,required this.accessToken,required this.expiresAt}):_base=Uri.parse(baseUrl){if(_base.scheme!='https')throw ArgumentError('TPAY_HTTPS_REQUIRED');if(accessToken.isEmpty||!expiresAt.isAfter(DateTime.now()))throw ArgumentError('TPAY_SESSION_INVALID');}
 final Uri _base;final String accessToken;final DateTime expiresAt;final HttpClient _client=HttpClient()..connectionTimeout=const Duration(seconds:15);
 Uri _uri(String path){final target=_base.resolve(path.startsWith('/')?path.substring(1):path);if(target.scheme!='https'||target.origin!=_base.origin)throw ArgumentError('TPAY_API_ORIGIN_INVALID');return target;}
 Future<HttpClientResponse> get(String path) async{_valid();final request=await _client.getUrl(_uri(path));request.followRedirects=false;request.headers..set(HttpHeaders.authorizationHeader,'Bearer $accessToken')..set(HttpHeaders.acceptHeader,'application/json');return request.close();}
 Future<Uint8List> getPrivateImage(String mediaId,{required int expectedBytes}) async{_valid();if(mediaId.trim().isEmpty||expectedBytes<=0||expectedBytes>12582912)throw ArgumentError('TPAY_PRIVATE_IMAGE_SIZE_INVALID');final path='/v1/construction/client/media/${Uri.encodeComponent(mediaId)}/content';final request=await _client.getUrl(_uri(path));request.followRedirects=false;request.headers..set(HttpHeaders.authorizationHeader,'Bearer $accessToken')..set(HttpHeaders.acceptHeader,'image/jpeg,image/png,image/webp');final response=await request.close();if(response.statusCode!=HttpStatus.ok){await response.drain<void>();throw StateError('TPAY_PRIVATE_MEDIA_HTTP_${response.statusCode}');}final mime=(response.headers.contentType?.mimeType??'').toLowerCase();if(!['image/jpeg','image/png','image/webp'].contains(mime)){await response.drain<void>();throw StateError('TPAY_PRIVATE_MEDIA_TYPE_INVALID');}final declared=response.contentLength;if(declared>=0&&declared!=expectedBytes){await response.drain<void>();throw StateError('TPAY_PRIVATE_MEDIA_LENGTH_INVALID');}final bytes=await response.fold<List<int>>(<int>[],(buffer,chunk){if(chunk.length>12582912-buffer.length)throw StateError('TPAY_PRIVATE_MEDIA_TOO_LARGE');buffer.addAll(chunk);return buffer;});if(bytes.length!=expectedBytes)throw StateError('TPAY_PRIVATE_MEDIA_LENGTH_INVALID');return Uint8List.fromList(bytes);}
 Future<HttpClientResponse> put(String path,Object body,String idempotencyKey) async{_valid();if(idempotencyKey.trim().isEmpty)throw ArgumentError('TPAY_IDEMPOTENCY_KEY_REQUIRED');final request=await _client.putUrl(_uri(path));request.followRedirects=false;request.headers..set(HttpHeaders.authorizationHeader,'Bearer $accessToken')..set(HttpHeaders.acceptHeader,'application/json')..contentType=ContentType.json..set('x-idempotency-key',idempotencyKey);request.write(jsonEncode(body));return request.close();}
 Future<HttpClientResponse> patch(String path,Object body,String idempotencyKey) async{_valid();if(idempotencyKey.trim().isEmpty)throw ArgumentError("TPAY_IDEMPOTENCY_KEY_REQUIRED");final request=await _client.patchUrl(_uri(path));request.followRedirects=false;request.headers..set(HttpHeaders.authorizationHeader,"Bearer $accessToken")..set(HttpHeaders.acceptHeader,"application/json")..contentType=ContentType.json..set("x-idempotency-key",idempotencyKey);request.write(jsonEncode(body));return request.close();}
 Future<HttpClientResponse> post(String path,Object body,String idempotencyKey) async{_valid();if(idempotencyKey.trim().isEmpty)throw ArgumentError('TPAY_IDEMPOTENCY_KEY_REQUIRED');final request=await _client.postUrl(_uri(path));request.followRedirects=false;request.headers..set(HttpHeaders.authorizationHeader,'Bearer $accessToken')..set(HttpHeaders.acceptHeader,'application/json')..contentType=ContentType.json..set('x-idempotency-key',idempotencyKey);request.write(jsonEncode(body));return request.close();}
 Stream<Map<String,dynamic>> streamEvents(String path) async* {
  String? lastEventId;
  var backoff=1;
  while(true){
   _valid();
   try{
    final request=await _client.getUrl(_uri(path));
    request.followRedirects=false;
    request.headers
      ..set(HttpHeaders.authorizationHeader,'Bearer $accessToken')
      ..set(HttpHeaders.acceptHeader,'text/event-stream');
    if(lastEventId!=null)request.headers.set('Last-Event-ID',lastEventId);
    final response=await request.close();
    if(response.statusCode>=400&&response.statusCode<500){
      throw StateError('TPAY_STREAM_HTTP_${response.statusCode}');
    }
    if(response.statusCode!=200){
      await Future<void>.delayed(Duration(seconds:backoff));
      backoff=(backoff*2).clamp(1,30).toInt();
      continue;
    }
    backoff=1;
    yield {'kind':'connected'};
    var buffer='';
    await for(final chunk in response.transform(utf8.decoder)){
      buffer+=chunk;
      var boundary=buffer.indexOf('\n\n');
      while(boundary>=0){
        final frame=buffer.substring(0,boundary);
        buffer=buffer.substring(boundary+2);
        String? frameId;
        final dataLines=<String>[];
        for(final line in frame.split(RegExp(r'\r?\n'))){
          if(line.startsWith('id:'))frameId=line.substring(3).trim();
          if(line.startsWith('data:'))dataLines.add(line.substring(5).trimLeft());
        }
        if(frameId!=null&&frameId!='resync')lastEventId=frameId;
        if(dataLines.isNotEmpty){
          final decoded=jsonDecode(dataLines.join('\n'));
          if(decoded is Map<String,dynamic>){
            if(decoded['kind']=='resync_required')lastEventId=null;
            yield decoded;
          }
        }
        boundary=buffer.indexOf('\n\n');
      }
    }
   }catch(error){
    if(error is StateError&&error.message.startsWith('TPAY_STREAM_HTTP_'))rethrow;
   }
   yield {'kind':'reconnecting'};
   await Future<void>.delayed(Duration(seconds:backoff));
   backoff=(backoff*2).clamp(1,30).toInt();
  }
 }
 void _valid(){if(!expiresAt.isAfter(DateTime.now()))throw StateError('TPAY_SESSION_EXPIRED');}void close()=>_client.close(force:true);
}
