// lib/providers/song_provider.dart
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'dart:convert';
import 'dart:async';

class SongProvider extends ChangeNotifier {
  String currentSong = "Unknown";
  String currentArtist = "";
  List<Map<String, dynamic>> lyrics = []; // [{time: 12.5, text: "Hello world"}]
  int currentLineIndex = -1;
  bool isListening = false;
  Timer? _timer;
  double syncProgress = 0.0; // 0-1 for lipsync visual

  Future<void> recognizeSong() async {
    isListening = true;
    notifyListeners();

    // Simulate / call your backend
    try {
      final response = await http.post(
        Uri.parse('https://your-backend.com/recognize'), // or AudD.io directly
        body: jsonEncode({'audio': 'base64-audio-here'}), // real: use record pkg
      );

      if (response.statusCode == 200) {
        final data = jsonDecode(response.body);
        currentSong = data['title'] ?? "Unknown";
        currentArtist = data['artist'] ?? "";
        await _fetchLyrics(data['title'], data['artist']);
      }
    } catch (e) {
      currentSong = "Error: $e";
    }

    isListening = false;
    notifyListeners();
  }

  Future<void> _fetchLyrics(String title, String artist) async {
    // Call Musixmatch / LRCLIB / your backend
    // For MVP: fake timed lyrics
    lyrics = [
      {'time': 0.0, 'text': "Welcome to InVerse"},
      {'time': 5.0, 'text': "Where verses come alive"},
      {'time': 10.0, 'text': "Line by line we analyze"},
      // ...
    ];
    startLyricSync();
  }

  void startLyricSync() {
    int index = 0;
    _timer = Timer.periodic(const Duration(milliseconds: 100), (timer) {
      // Simulate current playback time (real: from just_audio position)
      double fakeTime = DateTime.now().millisecondsSinceEpoch / 1000.0 % 60;
      while (index < lyrics.length && lyrics[index]['time'] < fakeTime) {
        index++;
      }
      if (index != currentLineIndex) {
        currentLineIndex = index;
        syncProgress = 0.0;
        notifyListeners();
      } else {
        // Progress for current line (lipsync visual)
        syncProgress = (fakeTime - lyrics[index]['time']) / 5.0; // assume 5s line
        syncProgress = syncProgress.clamp(0.0, 1.0);
        notifyListeners();
      }
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }
}
