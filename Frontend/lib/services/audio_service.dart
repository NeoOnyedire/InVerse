import 'package:record/record.dart';
import 'package:http/http.dart' as http;
import 'dart:convert';

class AudioService {
  static final _record = Record();

  static Future<Map<String, dynamic>> recognizeFromMic() async {
    if (await _record.hasPermission() == false) {
      throw Exception('No mic permission');
    }

    await _record.start(
      encoder: AudioEncoder.aacLc,
      bitRate: 128000,
      samplingRate: 44100,
    );

    await Future.delayed(const Duration(seconds: 6)); // typical Shazam listen time

    final path = await _record.stop();

    // Read file → base64 → send to backend
    // For MVP: use AudD.io / ACRCloud directly if you prefer no backend

    final bytes = await File(path!).readAsBytes();
    final base64Audio = base64Encode(bytes);

    final res = await http.post(
      Uri.parse('http://localhost:8000/api/recognize'), // your FastAPI
      headers: {'Content-Type': 'application/json'},
      body: jsonEncode({'audio_base64': base64Audio}),
    );

    if (res.statusCode != 200) throw Exception('Recognition failed');
    return jsonDecode(res.body);
  }
}