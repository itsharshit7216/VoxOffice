export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.2"
  }
  public: {
    Tables: {
      audit_logs: {
        Row: {
          action: string
          actor_name: string
          actor_user_id: string | null
          created_at: string
          details: string
          id: string
          room_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          actor_name: string
          actor_user_id?: string | null
          created_at?: string
          details?: string
          id: string
          room_id: string
        }
        Update: {
          action?: string
          actor_name?: string
          actor_user_id?: string | null
          created_at?: string
          details?: string
          id?: string
          room_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "audit_logs_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      chat_messages: {
        Row: {
          content: string
          created_at: string
          id: string
          is_decision: boolean
          room_id: string
          sender_name: string
          sender_participant_id: string
          sender_role: string
          sender_user_id: string
        }
        ComputedFields: never
        Insert: {
          content: string
          created_at?: string
          id: string
          is_decision?: boolean
          room_id: string
          sender_name: string
          sender_participant_id: string
          sender_role: string
          sender_user_id: string
        }
        Update: {
          content?: string
          created_at?: string
          id?: string
          is_decision?: boolean
          room_id?: string
          sender_name?: string
          sender_participant_id?: string
          sender_role?: string
          sender_user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "chat_messages_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      host_presets: {
        Row: {
          created_at: string
          id: string
          initial_workspace: string
          name: string
          policies_json: NonNullable<Json>
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id: string
          initial_workspace?: string
          name: string
          policies_json?: NonNullable<Json>
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          initial_workspace?: string
          name?: string
          policies_json?: NonNullable<Json>
          user_id?: string
        }
        Relationships: []
      }
      meeting_files: {
        Row: {
          controller_name: string | null
          controller_participant_id: string | null
          controller_user_id: string | null
          created_at: string
          id: string
          owner_name: string
          owner_participant_id: string
          owner_user_id: string
          room_id: string
          share_settings_json: NonNullable<Json>
          state_b64: string
          title: string
          updated_at: string
          workspace: string
        }
        ComputedFields: never
        Insert: {
          controller_name?: string | null
          controller_participant_id?: string | null
          controller_user_id?: string | null
          created_at?: string
          id: string
          owner_name: string
          owner_participant_id: string
          owner_user_id: string
          room_id: string
          share_settings_json?: NonNullable<Json>
          state_b64?: string
          title: string
          updated_at?: string
          workspace: string
        }
        Update: {
          controller_name?: string | null
          controller_participant_id?: string | null
          controller_user_id?: string | null
          created_at?: string
          id?: string
          owner_name?: string
          owner_participant_id?: string
          owner_user_id?: string
          room_id?: string
          share_settings_json?: NonNullable<Json>
          state_b64?: string
          title?: string
          updated_at?: string
          workspace?: string
        }
        Relationships: [
          {
            foreignKeyName: "meeting_files_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      participants: {
        Row: {
          can_edit_doc: boolean
          can_edit_slide: boolean
          can_speak: boolean
          color: string
          email: string
          force_muted: boolean
          id: string
          joined_at: string
          name: string
          role: string
          room_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          can_edit_doc?: boolean
          can_edit_slide?: boolean
          can_speak?: boolean
          color: string
          email: string
          force_muted?: boolean
          id: string
          joined_at?: string
          name: string
          role: string
          room_id: string
          user_id: string
        }
        Update: {
          can_edit_doc?: boolean
          can_edit_slide?: boolean
          can_speak?: boolean
          color?: string
          email?: string
          force_muted?: boolean
          id?: string
          joined_at?: string
          name?: string
          role?: string
          room_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "participants_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: false
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          created_at: string
          default_mic_device_id: string
          display_name: string
          email: string
          id: string
          join_muted: boolean
          push_to_talk: boolean
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          default_mic_device_id?: string
          display_name: string
          email: string
          id: string
          join_muted?: boolean
          push_to_talk?: boolean
          updated_at?: string
        }
        Update: {
          created_at?: string
          default_mic_device_id?: string
          display_name?: string
          email?: string
          id?: string
          join_muted?: boolean
          push_to_talk?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      room_documents: {
        Row: {
          doc_state_b64: string
          room_id: string
          slides_state_b64: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          doc_state_b64?: string
          room_id: string
          slides_state_b64?: string
          updated_at?: string
        }
        Update: {
          doc_state_b64?: string
          room_id?: string
          slides_state_b64?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "room_documents_room_id_fkey"
            columns: ["room_id"]
            isOneToOne: true
            referencedRelation: "rooms"
            referencedColumns: ["id"]
          },
        ]
      }
      rooms: {
        Row: {
          agenda: string
          code: string
          created_at: string
          ended_at: string | null
          has_passcode: boolean
          host_participant_id: string
          host_user_id: string
          id: string
          passcode_hash: string | null
          policies_json: NonNullable<Json>
          presenter_json: NonNullable<Json>
          status: string
          title: string
        }
        ComputedFields: never
        Insert: {
          agenda?: string
          code: string
          created_at?: string
          ended_at?: string | null
          has_passcode?: boolean
          host_participant_id: string
          host_user_id: string
          id?: string
          passcode_hash?: string | null
          policies_json?: NonNullable<Json>
          presenter_json?: NonNullable<Json>
          status?: string
          title: string
        }
        Update: {
          agenda?: string
          code?: string
          created_at?: string
          ended_at?: string | null
          has_passcode?: boolean
          host_participant_id?: string
          host_user_id?: string
          id?: string
          passcode_hash?: string | null
          policies_json?: NonNullable<Json>
          presenter_json?: NonNullable<Json>
          status?: string
          title?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      set_room_passcode: {
        Args: { p_hash: string; p_room_id: string }
        Returns: undefined
      }
      verify_room_passcode: {
        Args: { p_hash: string; p_room_id: string }
        Returns: boolean
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
