import { useRef, useState } from "react"
import { type GestureResponderEvent, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"

import { Text } from "./ui/text"

export const LETTER_RAIL_WIDTH = 22

const MAX_LETTER_HEIGHT = 18

// Room for the mini player, which floats over the bottom of book screens
const PLAYER_CLEARANCE = 88

interface Props {
  letters: readonly string[]
  onSelect: (letter: string) => void
}

/**
 * A strip of index letters along the right edge. Touching or dragging over it
 * jumps the list to that letter, like the side index in a contacts app.
 * Render it inside a container that the rail and its bubble can position
 * themselves against, and leave LETTER_RAIL_WIDTH of room beside the right
 * safe area inset for it.
 */
export function LetterRail({ letters, onSelect }: Props) {
  const insets = useSafeAreaInsets()
  const [height, setHeight] = useState(0)
  const [active, setActive] = useState<string | null>(null)
  const lastLetter = useRef<string | null>(null)
  // The rail's top in page coordinates, so a drag can be followed by pageY
  const railTop = useRef(0)

  if (letters.length < 2) return null

  const letterHeight = Math.min(
    MAX_LETTER_HEIGHT,
    height > 0 ? height / letters.length : MAX_LETTER_HEIGHT,
  )
  const blockTop = Math.max(0, (height - letterHeight * letters.length) / 2)

  function pick(event: GestureResponderEvent) {
    const offset = event.nativeEvent.pageY - railTop.current - blockTop
    const index = Math.min(
      letters.length - 1,
      Math.max(0, Math.floor(offset / letterHeight)),
    )
    const letter = letters[index]
    if (!letter || letter === lastLetter.current) return
    lastLetter.current = letter
    setActive(letter)
    onSelect(letter)
  }

  function release() {
    lastLetter.current = null
    setActive(null)
  }

  return (
    <>
      {/* Hidden from screen readers, who scroll the list instead */}
      <View
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
        className="absolute top-0 justify-center"
        style={{
          right: insets.right,
          bottom: PLAYER_CLEARANCE + insets.bottom,
          width: LETTER_RAIL_WIDTH,
        }}
        onLayout={(event) => {
          setHeight(event.nativeEvent.layout.height)
        }}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={(event) => {
          // locationY is only relative to the rail while the finger is on it;
          // Android measures later moves from whatever view is under the
          // finger, so moves are followed by pageY instead.
          railTop.current =
            event.nativeEvent.pageY - event.nativeEvent.locationY
          pick(event)
        }}
        onResponderMove={pick}
        onResponderRelease={release}
        onResponderTerminate={release}
      >
        {/* The letters ignore touches so locationY on grant is the rail's */}
        <View pointerEvents="none" className="items-center">
          {letters.map((letter) => (
            <Text
              key={letter}
              className="text-primary font-semibold"
              maxFontSizeMultiplier={1}
              style={{
                fontSize: Math.min(11, letterHeight - 2),
                height: letterHeight,
                lineHeight: letterHeight,
              }}
            >
              {letter}
            </Text>
          ))}
        </View>
      </View>
      {active && (
        <View
          pointerEvents="none"
          className="absolute inset-0 items-center justify-center"
        >
          <View className="bg-secondary h-20 w-20 items-center justify-center rounded-2xl">
            <Text className="text-4xl font-semibold" maxFontSizeMultiplier={1}>
              {active}
            </Text>
          </View>
        </View>
      )}
    </>
  )
}
