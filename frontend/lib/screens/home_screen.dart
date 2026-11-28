// lib/screens/home_screen.dart
import 'package:flutter/material.dart';
import 'package:inverse_app/providers/song_provider.dart';
import 'package:provider/provider.dart';

class HomeScreen extends StatelessWidget {
  const HomeScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final provider = Provider.of<SongProvider>(context);

    return Scaffold(
      appBar: AppBar(title: const Text('InVerse')),
      body: Center(
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Text(
              provider.currentSong,
              style: const TextStyle(fontSize: 32, fontWeight: FontWeight.bold),
            ),
            Text(provider.currentArtist),
            const SizedBox(height: 40),
            if (provider.lyrics.isNotEmpty)
              Expanded(
                child: ListView.builder(
                  itemCount: provider.lyrics.length,
                  itemBuilder: (ctx, i) {
                    bool isCurrent = i == provider.currentLineIndex;
                    return AnimatedContainer(
                      duration: const Duration(milliseconds: 300),
                      padding: const EdgeInsets.all(12),
                      color: isCurrent ? Colors.blue.withOpacity(0.3) : null,
                      child: Text(
                        provider.lyrics[i]['text'],
                        style: TextStyle(
                          fontSize: isCurrent ? 24 : 18,
                          fontWeight: isCurrent ? FontWeight.bold : FontWeight.normal,
                        ),
                      ),
                    );
                  },
                ),
              ),
            if (provider.currentLineIndex >= 0)
              Padding(
                padding: const EdgeInsets.all(16),
                child: LinearProgressIndicator(
                  value: provider.syncProgress,
                  minHeight: 12,
                  backgroundColor: Colors.grey,
                  valueColor: const AlwaysStoppedAnimation<Color>(Colors.green),
                ),
              ),
            const SizedBox(height: 40),
            ElevatedButton.icon(
              icon: Icon(provider.isListening ? Icons.mic : Icons.mic_none),
              label: Text(provider.isListening ? "Listening..." : "Listen / Recognize"),
              onPressed: provider.isListening ? null : provider.recognizeSong,
              style: ElevatedButton.styleFrom(
                padding: const EdgeInsets.symmetric(horizontal: 40, vertical: 20),
              ),
            ),
          ],
        ),
      ),
    );
  }
}