import { Text, View } from "react-native";
import { colors, PROCESS_STEPS } from "../theme/tokens.js";

const order = PROCESS_STEPS.map((s) => s.id);

export default function ProgressSteps({ stage = "uploaded", failed = false }) {
  const idx = Math.max(0, order.indexOf(stage));
  return (
    <View style={{ flexDirection: "row", gap: 8, marginTop: 12 }}>
      {PROCESS_STEPS.map((step, i) => {
        const done = !failed && i < idx;
        const current = i === idx;
        const bar =
          failed && current ? colors.danger : done || current ? colors.ink : colors.gray[200];
        return (
          <View key={step.id} style={{ flex: 1 }}>
            <View style={{ height: 4, borderRadius: 99, backgroundColor: colors.gray[200], overflow: "hidden" }}>
              <View style={{ height: 4, width: done || current || (failed && current) ? "100%" : "0%", backgroundColor: bar }} />
            </View>
            <Text style={{ marginTop: 6, fontSize: 11, color: done || current ? colors.ink : colors.gray[500], fontWeight: done || current ? "600" : "400" }}>
              {step.label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}
