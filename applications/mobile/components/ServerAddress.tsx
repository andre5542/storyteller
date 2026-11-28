import { Link } from "expo-router"
import { PencilIcon } from "lucide-react-native"
import { useState } from "react"
import { Alert, View } from "react-native"

import { Button } from "@/components/ui/button"
import { Icon } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { Text } from "@/components/ui/text"
import { useAppDispatch } from "@/store/appState"
import {
  useListServersQuery,
  useUpdateServerAddressMutation,
} from "@/store/localApi"
import { serverApi } from "@/store/serverApi"
import { type UUID } from "@/uuid"

/**
 * A server's address with an edit button. Editing changes the address of
 * the existing entry, so its login, books and downloads stay.
 */
export function ServerAddress({
  server,
}: {
  server: { uuid: UUID; baseUrl: string }
}) {
  const dispatch = useAppDispatch()
  const { data: servers } = useListServersQuery()
  const [updateAddress, { isLoading }] = useUpdateServerAddressMutation()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState("")

  const serverUrl = new URL(server.baseUrl)
  const homepageUrl = new URL("/", serverUrl.origin)

  async function save() {
    let input = text.trim()
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) input = `http://${input}`

    let url: URL
    try {
      url = new URL(input)
    } catch {
      Alert.alert(
        "Check the address",
        "Enter something like http://192.168.1.10:8001 or https://storyteller.example.com",
      )
      return
    }

    const taken = servers?.find(
      (other) =>
        other.uuid !== server.uuid &&
        new URL(other.baseUrl).origin === url.origin,
    )
    if (taken) {
      Alert.alert(
        "Address already added",
        "Another server entry already uses this address.",
      )
      return
    }

    try {
      await updateAddress({
        uuid: server.uuid,
        baseUrl: new URL("/", url.origin).toString(),
      }).unwrap()
    } catch (error) {
      Alert.alert(
        "Couldn't change the address",
        error instanceof Error ? error.message : String(error),
      )
      return
    }

    // Check the new address now, so the connection status updates
    void dispatch(
      serverApi.endpoints.listStatuses.initiate(
        { serverUuid: server.uuid },
        { forceRefetch: true, subscribe: false },
      ),
    )
    setEditing(false)
  }

  if (!editing) {
    return (
      <View className="mb-1 flex-row items-center gap-1">
        <Link className="shrink" href={homepageUrl.toString()}>
          <Text className="text-link">{serverUrl.host}</Text>
        </Link>
        <Button
          accessibilityLabel={`Edit the address of ${serverUrl.hostname}`}
          variant="ghost"
          size="icon"
          onPress={() => {
            setText(homepageUrl.toString())
            setEditing(true)
          }}
        >
          <Icon as={PencilIcon} size={16} className="text-muted-foreground" />
        </Button>
      </View>
    )
  }

  return (
    <View className="mb-2 gap-2">
      <Input
        accessibilityLabel="Server address"
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus
        keyboardType="url"
        returnKeyType="done"
        value={text}
        onChangeText={setText}
        onSubmitEditing={() => void save()}
      />
      <View className="flex-row gap-2">
        <Button size="sm" disabled={isLoading} onPress={() => void save()}>
          <Text>Save</Text>
        </Button>
        <Button size="sm" variant="ghost" onPress={() => setEditing(false)}>
          <Text>Cancel</Text>
        </Button>
      </View>
    </View>
  )
}
