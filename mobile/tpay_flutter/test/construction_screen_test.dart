import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:tpay_mobile/construction_screen.dart';

void main() {
  testWidgets('Construction OS requires a real session and does not display demo data', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: ConstructionScreen()));
    expect(find.text('Session sécurisée requise'), findsOneWidget);
    expect(find.text('Connectez-vous à une organisation Construction. Aucune donnée fictive n’est affichée.'), findsOneWidget);
    expect(find.text('Projets'), findsNothing);
  });
}
