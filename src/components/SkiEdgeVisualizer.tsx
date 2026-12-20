import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Svg, { Line, Rect, G } from 'react-native-svg';

interface Props {
  edgeLeft: number;
  edgeRight: number;
}

export const SkiEdgeVisualizer: React.FC<Props> = ({ edgeLeft, edgeRight }) => {
  const clamp = (v: number) => Math.max(-75, Math.min(75, v));
  const lAng = clamp(edgeLeft);
  const rAng = clamp(edgeRight);

  return (
    <View style={styles.card}>
      <Text style={styles.title}>LIVE KANTENWINKEL (HECKANSICHT)</Text>
      <Svg width="100%" height={135} viewBox="0 0 320 135">
        {/* Schneelinie */}
        <Line x1="20" y1="108" x2="300" y2="108" stroke="#334155" strokeWidth="2" strokeDasharray="6 4" />

        {/* Linker Ski + Schaft */}
        <G transform={`translate(105, 102) rotate(${lAng})`}>
          <Rect x="-24" y="-4" width="48" height="8" rx="3" fill="#38bdf8" />
          <Line x1="0" y1="-4" x2="0" y2="-62" stroke="#38bdf8" strokeWidth="4" strokeLinecap="round" />
        </G>

        {/* Rechter Ski + Schaft */}
        <G transform={`translate(215, 102) rotate(${rAng})`}>
          <Rect x="-24" y="-4" width="48" height="8" rx="3" fill="#f97316" />
          <Line x1="0" y1="-4" x2="0" y2="-62" stroke="#f97316" strokeWidth="4" strokeLinecap="round" />
        </G>
      </Svg>

      <View style={styles.row}>
        <Text style={[styles.angleText, { color: '#38bdf8' }]}>L: {edgeLeft.toFixed(1)}°</Text>
        <Text style={styles.diffText}>Δ {Math.abs(edgeLeft - edgeRight).toFixed(1)}°</Text>
        <Text style={[styles.angleText, { color: '#f97316' }]}>R: {edgeRight.toFixed(1)}°</Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  card: { backgroundColor: '#111827', borderRadius: 16, padding: 14, borderWidth: 1, borderColor: '#1f2937' },
  title: { color: '#94a3b8', fontSize: 11, fontWeight: '700', letterSpacing: 1, marginBottom: 6 },
  row: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 },
  angleText: { fontSize: 18, fontWeight: '700' },
  diffText: { color: '#cbd5e1', fontSize: 15, fontWeight: '600' },
});